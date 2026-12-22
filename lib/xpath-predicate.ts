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

function descendantPredicate(selector: string) {
  const path = /^\.?\/\/(\*|[a-zA-Z_][\w.-]*)\[/.exec(selector);
  if (!path) {
    return;
  }
  const tag = path[1];
  const conditions: Condition[] = [];
  // Read complete quoted strings before recognizing boolean operators.
  const input =
    /(?:(contains|starts-with|ends-with|matches)\()?(?:(normalize-space|lower-case|upper-case)\(@([a-z][a-z-]*)\)|@([a-z][a-z-]*))/y;
  const literal = /[ \t]*([=,])[ \t]*(?:"([^"\r]*)"|'([^'\r]*)')/y;
  const separator = /\]$|[ \t]+(and|or)[ \t]+/y;
  let inNot = false;
  let offset = path[0].length;
  // Bound the per-node work even for long chains of comparisons.
  while (conditions.length < 8) {
    if (!inNot && selector.startsWith('not(', offset)) {
      inNot = true;
      offset += 4;
    }
    const negate = inNot;
    input.lastIndex = offset;
    const match = input.exec(selector);
    if (!match) {
      return;
    }
    const [, fn, transform, transformed, raw] = match;
    const attribute = transformed ?? raw;
    literal.lastIndex = input.lastIndex;
    const value = literal.exec(selector);
    const expectedOperator = fn ? ',' : '=';
    if ((value && value[1] !== expectedOperator) || (!value && (!raw || fn))) {
      return;
    }
    offset = value ? literal.lastIndex : input.lastIndex;
    if (fn && selector[offset++] !== ')') {
      return;
    }
    if (inNot && selector[offset] === ')') {
      inNot = false;
      offset++;
    }
    // not(A or B) is equivalent to not(A) and not(B). Keep one flat
    // conjunction and delegate other groupings to the isolated evaluator.
    separator.lastIndex = offset;
    const join = separator.exec(selector);
    if (!join || (inNot ? join[1] !== 'or' : join[1] === 'or')) {
      return;
    }
    const last = join[0] === ']';
    const pattern = value && (value[2] ?? value[3]);
    // An existing attribute, including an empty one, is a non-empty node sequence.
    const test: Test | undefined = pattern === null ? (v) => v !== null : comparison(fn, pattern);
    if (!test) {
      if (pattern !== null && !negate && !transform && !conditions.length && last) {
        return {tag, attribute, pattern};
      }
      return;
    }
    conditions.push({
      attribute,
      test: (v) => test(transform ? transformValue(transform, v ?? '') : v) !== negate,
    });
    if (last) {
      return {tag, conditions};
    }
    offset = separator.lastIndex;
  }
}

export function planXPath(selector: string, scoped: boolean) {
  const indexed = !scoped && /^\(\/\/([a-zA-Z_][\w.-]*)\)\[([1-9]\d{0,8})\]$/.exec(selector);
  // Only an outer position applies to the entire result sequence.
  const position = !scoped && selector.startsWith('(') && /\)\[([1-9]\d{0,8}|last\(\))\]$/.exec(selector);
  const path = position ? selector.slice(1, position.index) : selector;
  const predicate = !scoped || path.startsWith('.//') ? descendantPredicate(path) : undefined;

  return {
    indexed: indexed && indexed[1] !== 'hierarchy' ? indexed : undefined,
    position,
    predicate: position && !predicate?.conditions ? undefined : predicate,
  };
}
