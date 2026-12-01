import { expect } from 'bun:test';
import type { TestApp } from './helpers.js';

/**
 * The slice of supertest the Nest integration suite uses (`request(url).get(path).set(...).send(...).expect(...)`),
 * over `fetch`, so its specs port with their assertions unchanged. supertest itself needs a Node `http.Server`.
 */
export interface TestResponse {
  status: number;
  text: string;
  body: any;
  headers: Record<string, string>;
  header: Record<string, string>;
}

type Expectation =
  | [status: number]
  | [status: number, body: unknown]
  | [body: string | RegExp | object]
  | [header: string, value: string | RegExp]
  | [check: (res: TestResponse) => unknown];

// A real Promise (bun:test only awaits real Promises returned from `it`), sent once the synchronous
// `.set()/.send()/.expect()` chain is built.
class TestRequest extends Promise<TestResponse> {
  static override get [Symbol.species]() {
    return Promise;
  }

  private readonly headers: Record<string, string> = {};
  private body?: string;
  private readonly expectations: Expectation[] = [];

  constructor(
    private readonly method: string,
    private readonly url: string,
    private readonly send_: (request: Request) => Promise<Response>,
  ) {
    let settle!: [(value: TestResponse) => void, (reason: unknown) => void];
    super((resolve, reject) => (settle = [resolve, reject]));
    queueMicrotask(() => this.run().then(...settle));
  }

  set(name: string | Record<string, string>, value?: string): this {
    if (typeof name === 'string') this.headers[name.toLowerCase()] = value!;
    else for (const [k, v] of Object.entries(name)) this.headers[k.toLowerCase()] = v;
    return this;
  }

  send(body: unknown): this {
    if (typeof body === 'string') {
      this.body = body;
      this.headers['content-type'] ??= 'application/x-www-form-urlencoded';
    } else {
      this.body = JSON.stringify(body);
      this.headers['content-type'] ??= 'application/json';
    }
    return this;
  }

  expect(...args: Expectation): this {
    this.expectations.push(args);
    return this;
  }

  private async run(): Promise<TestResponse> {
    const res = await this.send_(
      new Request(this.url, {
        method: this.method,
        headers: this.headers,
        body: this.body,
        redirect: 'manual',
      }),
    );
    const text = await res.text();
    const headers = Object.fromEntries(res.headers);
    let body: unknown = {};
    if (/json/.test(headers['content-type'] ?? '') && text) body = JSON.parse(text);
    const out: TestResponse = { status: res.status, text, body, headers, header: headers };
    for (const e of this.expectations) check(out, e);
    return out;
  }
}

function check(res: TestResponse, e: Expectation): void {
  const [a, b] = e as [unknown, unknown];
  if (typeof a === 'function') return void a(res);
  if (typeof a === 'number') {
    expect(res.status).toBe(a);
    if (e.length === 2) checkBody(res, b);
    return;
  }
  if (typeof a === 'string' && e.length === 2) {
    const value = res.headers[a.toLowerCase()];
    if (b instanceof RegExp) expect(value).toMatch(b);
    else expect(value).toBe(b as string);
    return;
  }
  checkBody(res, a);
}

function checkBody(res: TestResponse, expected: unknown): void {
  if (expected instanceof RegExp) expect(res.text).toMatch(expected);
  else if (typeof expected === 'string') expect(res.text).toBe(expected);
  else expect(res.body).toEqual(expected);
}

const VERBS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'search'] as const;

/**
 * `request(t).get('/path')` for an app started with `bootstrap()`. Requests go over the socket; a path starting
 * with `//` goes in-process through `adapter.fetch`, because Bun's `fetch` client collapses a leading `//`.
 */
export function request(t: TestApp): Record<(typeof VERBS)[number], (path: string) => TestRequest> {
  return Object.fromEntries(
    VERBS.map((verb) => [
      verb,
      (path: string) =>
        new TestRequest(verb.toUpperCase(), (typeof t === 'string' ? t : t.url) + path, (req) =>
          typeof t !== 'string' && path.startsWith('//') ? t.adapter.fetch(req) : fetch(req),
        ),
    ]),
  ) as never;
}
