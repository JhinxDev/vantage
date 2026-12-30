import type { Reply } from "./respond.js";

export type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

type ParamNames<P extends string> = P extends `${string}:${infer Name}/${infer Rest}`
  ? Name | ParamNames<Rest>
  : P extends `${string}:${infer Name}`
    ? Name
    : never;

export type Params<P extends string> = Record<ParamNames<P>, number>;

export interface RouteOptions {
  /** The browser extension calls this route, so extension origins may use it. */
  extension?: boolean;
}

export interface Route<C> extends RouteOptions {
  method: Method;
  pattern: string;
  handler: (context: C, params: Record<string, number>) => Reply | Promise<Reply>;
}

export type RouteMatch<C> =
  | { kind: "found"; route: Route<C>; params: Record<string, number> }
  | { kind: "method_not_allowed"; allow: string[] }
  | { kind: "not_found" };

/** `:name` in a pattern stands for a whole number. HEAD is answered by the GET route. */
export class Router<C> {
  private readonly routes: Array<Route<C> & { regex: RegExp; names: string[] }> = [];

  add<P extends string>(
    method: Method,
    pattern: P,
    handler: (context: C, params: Params<P>) => Reply | Promise<Reply>,
    options: RouteOptions = {},
  ): void {
    const names: string[] = [];
    const source = pattern.replace(/:([A-Za-z]+)/g, (_, name: string) => {
      names.push(name);
      return "(\\d+)";
    });
    this.routes.push({
      ...options,
      method,
      pattern,
      handler: handler as Route<C>["handler"],
      regex: new RegExp(`^${source}$`),
      names,
    });
  }

  match(method: string, pathname: string): RouteMatch<C> {
    const wanted = method === "HEAD" ? "GET" : method;
    const allow = new Set<string>();
    for (const route of this.routes) {
      const found = route.regex.exec(pathname);
      if (!found) continue;
      const values = found.slice(1).map(Number);
      if (!values.every(Number.isSafeInteger)) continue;
      if (route.method === wanted) {
        const params = Object.fromEntries(route.names.map((name, i) => [name, values[i]]));
        return { kind: "found", route, params };
      }
      allow.add(route.method);
      if (route.method === "GET") allow.add("HEAD");
    }
    return allow.size > 0 ? { kind: "method_not_allowed", allow: [...allow] } : { kind: "not_found" };
  }
}
