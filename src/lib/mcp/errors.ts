/**
 * Error types shared by every MCP tool in this project.
 *
 * Tool bodies throw `McpToolError` for *expected* failures (unknown collection,
 * locked write, bad cursor, …). `guarded()` in `./serialize` converts anything
 * thrown into a safe MCP error result, so these messages are model-facing:
 * keep them short, actionable, and free of secrets.
 */

/**
 * An expected, model-facing MCP tool failure.
 *
 * `Object.setPrototypeOf` is required so `instanceof McpToolError` keeps working
 * when TypeScript downlevels class extension of the built-in `Error`.
 */
export class McpToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'McpToolError';
    Object.setPrototypeOf(this, McpToolError.prototype);
  }
}
