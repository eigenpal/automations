// The few Node APIs the runtime and the test helpers use. Declared here so that the package builds without
// @types/node and its published declarations do not need them (no exported signature mentions a Node type).
declare module 'node:readline' {
  export function createInterface(options: { input: unknown }): AsyncIterable<string>;
}
declare module 'node:fs' {
  export function readdirSync(
    path: string,
    options: { withFileTypes: true }
  ): { name: string; isDirectory(): boolean }[];
  export function existsSync(path: string): boolean;
  export function readFileSync(path: string, encoding: 'utf8'): string;
  export function realpathSync(path: string): string;
}
declare module 'node:fs/promises' {
  export function readFile(path: string, encoding: 'utf8'): Promise<string>;
}
declare module 'node:path' {
  export function join(...parts: string[]): string;
  export function resolve(...parts: string[]): string;
  export function dirname(path: string): string;
  export function relative(from: string, to: string): string;
  export function isAbsolute(path: string): boolean;
  export const sep: string;
}
declare module 'node:module' {}
declare module 'node:url' {
  export function pathToFileURL(path: string): { href: string };
  export function fileURLToPath(url: string): string;
}
declare const process: {
  env: Record<string, string | undefined>;
  versions: Record<string, string | undefined>;
  cwd(): string;
  stdin: unknown;
  stdout: { write(text: string): boolean };
};
