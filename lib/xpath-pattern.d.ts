// xspattern 3.1 omits its declarations from its package exports.
declare module 'xspattern' {
  export function compile(pattern: string, options: {language: 'xpath'}): (value: string) => boolean;
}
