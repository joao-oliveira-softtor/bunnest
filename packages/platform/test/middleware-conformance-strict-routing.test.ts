import 'reflect-metadata';
import { describe, it } from 'bun:test';

// The original sets Express' "strict routing" through the Express instance
// (`express().set('strict routing', true)` passed to ExpressAdapter); the Bun adapter has no
// equivalent setting, so these cases cannot run here.
describe.each([[''], ['api']])('Middleware with strict routing (global prefix "%s")', () => {
  it.skip('should run the middleware for the root route of a controller', () => {});

  it.skip('should run the middleware for a route declared with a trailing slash', () => {});

  it.skip('should still skip the middleware for an excluded root route', () => {});
});
