/** Recognize a bounded subset of XPath descendant predicates. Any unconsumed
 * syntax goes to the isolated engine. Never compile client patterns here.
 */
type Test = (value: string | null) => boolean;
interface Condition {
  attribute: string;
  test: Test;
}

// With both ends anchored, a single ASCII range between literal strings
// has exactly one possible span. Check its characters in one pass.
function anchoredRange(pattern: string): Test | undefined {
  const range = /^\^([^.*+?^{}$()|[\]\\]*)\[([a-zA-Z0-9])(?:-([a-zA-Z0-9]))?\]([+*]?)([^.*+?^{}$()|[\]\\]*)\$$/.exec(
    pattern,
  );
  if (!range) {
    return;
  }
  const [, prefix, low, high = low, repeat, suffix] = range;
  if (low > high) {
    return;
  }
  return (input) => {
    const value = input ?? '';
    const end = value.length - suffix.length;
    const count = end - prefix.length;
    if (
      count < (repeat === '*' ? 0 : 1) ||
      (!repeat && count !== 1) ||
      !value.startsWith(prefix) ||
      !value.endsWith(suffix)
    ) {
      return false;
    }
    for (let i = prefix.length; i < end; i++) {
      if (value[i] < low || value[i] > high) {
        return false;
      }
    }
    return true;
  };
}

function comparison(fn: string | undefined, pattern: string): Test | undefined {
  if (!fn) {
    return (value) => value === pattern;
  }
  const start = fn === 'starts-with' || (fn === 'matches' && pattern.startsWith('^'));
  const end = fn === 'ends-with' || (fn === 'matches' && pattern.endsWith('$'));
  const text = fn === 'matches' ? pattern.slice(start ? 1 : 0, end ? -1 : undefined) : pattern;
  if (fn === 'matches' && /[.*+?^{}$()|[\]\\]/.test(text)) {
    return anchoredRange(pattern);
  }
  return (input) => {
    const value = input ?? '';
    if (start) {
      return end ? value === text : value.startsWith(text);
    }
    return end ? value.endsWith(text) : value.includes(text);
  };
}

function transformValue(fn: string, value: string) {
  if (fn === 'lower-case') {
    return value.toLowerCase();
  }
  if (fn === 'upper-case') {
    return value.toUpperCase();
  }
  return value.trim().replace(/\s+/g, ' ');
}

export function descendantPredicate(selector: string) {
  const path = /^\.?\/\/(\*|[a-zA-Z_][\w.-]*)\[/.exec(selector);
  if (!path) {
    return;
  }
  const tag = path[1];
  const conditions: Condition[] = [];
  // Consume complete quoted strings before looking for an "and" separator.
  const input =
    /(?:(contains|starts-with|ends-with|matches)\()?(?:(normalize-space|lower-case|upper-case)\(@([a-z][a-z-]*)\)|@([a-z][a-z-]*))/y;
  const literal = /[ \t]*([=,])[ \t]*(?:"([^"\r]*)"|'([^'\r]*)')(\))?(\]$|[ \t]+and[ \t]+)/y;
  input.lastIndex = path[0].length;
  // Bound the per-node work even for long chains of comparisons.
  while (conditions.length < 8) {
    const match = input.exec(selector);
    literal.lastIndex = input.lastIndex;
    const value = match && literal.exec(selector);
    if (!match || !value) {
      return;
    }
    const [, fn, transform, transformed, raw] = match;
    const [, operator, double, single, close, separator] = value;
    input.lastIndex = literal.lastIndex;
    if ((fn ? ',' : '=') !== operator || !!fn !== !!close) {
      return;
    }
    const attribute = transformed ?? raw;
    const pattern = double ?? single;
    const test = comparison(fn, pattern);
    if (!test) {
      if (!transform && !conditions.length && separator === ']') {
        return {tag, attribute, pattern};
      }
      return;
    }
    conditions.push({attribute, test: transform ? (value) => test(transformValue(transform, value ?? '')) : test});
    if (separator === ']') {
      return {tag, conditions};
    }
  }
}
