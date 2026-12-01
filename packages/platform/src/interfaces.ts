import type { INestApplication } from '@nestjs/common';
import type { BunAdapter } from './adapter.js';
import type { BodyParserOptions, ParserType } from './body-parser.js';
import type { StaticOptions } from './static.js';
import type { EngineCallback, ViewEngineOption } from './views.js';

/**
 * `INestApplication` plus the Bun-platform methods, mirroring `NestExpressApplication`.
 *
 * ```ts
 * const app = await NestFactory.create<NestBunApplication>(AppModule, new BunAdapter());
 * ```
 */
export interface NestBunApplication extends INestApplication {
  getHttpAdapter(): BunAdapter;
  useStaticAssets(path: string, options?: StaticOptions): this;
  setBaseViewsDir(path: string | string[]): this;
  setViewEngine(engine: ViewEngineOption): this;
  set(...args: any[]): any;
  engine(ext: string, fn: EngineCallback): this;
  enable(key: string): this;
  disable(key: string): this;
  /** Variable available to every rendered view (`app.locals` in Express). */
  setLocal(key: string, value: any): this;
  /** Register an extra body parser; `rawBody` is taken from the application options. */
  useBodyParser(type: ParserType, options?: BodyParserOptions): this;
}
