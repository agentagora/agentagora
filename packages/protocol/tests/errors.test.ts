import { describe, expect, it } from "vitest";
import { ErrorCodes, ErrorNames, makeRpcError } from "../src/errors.js";

describe("makeRpcError", () => {
  it("uses the canonical name when message is omitted", () => {
    const err = makeRpcError(ErrorCodes.ScopeDenied);
    expect(err.code).toBe(-32002);
    expect(err.message).toBe("aap.scope_denied");
    expect(err.data).toBeUndefined();
  });

  it("preserves custom message and data", () => {
    const err = makeRpcError(ErrorCodes.ScopeDenied, "missing scope", {
      scope: "agent.invoke",
    });
    expect(err.message).toBe("missing scope");
    expect(err.data).toEqual({ scope: "agent.invoke" });
  });

  it("leaves -32005 and -32006 to the settlement extension", () => {
    const codes: number[] = Object.values(ErrorCodes);
    expect(codes).not.toContain(-32005);
    expect(codes).not.toContain(-32006);
  });

  it("ErrorNames covers every ErrorCode", () => {
    for (const code of Object.values(ErrorCodes)) {
      expect(ErrorNames[code]).toBeTruthy();
    }
  });
});
