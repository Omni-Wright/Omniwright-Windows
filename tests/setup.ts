import "@testing-library/jest-dom/vitest";
import { afterEach, vi } from "vitest";
import { cleanup } from "@solidjs/testing-library";
import { webcrypto } from "node:crypto";
import { DecompressionStream } from "node:stream/web";
afterEach(() => cleanup());
// jsdom in a Vitest VM has its own globals and omits these browser APIs.
if (!globalThis.crypto?.subtle)
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: webcrypto,
  });
if (!globalThis.DecompressionStream)
  Object.defineProperty(globalThis, "DecompressionStream", {
    configurable: true,
    value: DecompressionStream,
  });
Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
  value: vi.fn(),
  writable: true,
});
