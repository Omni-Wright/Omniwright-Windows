export type Extension = {
  manifest: {
    api: 1;
    id: string;
    name: string;
    version: string;
    permissions: ("hardware.read" | "storage.local")[];
    commands: {
      id: string;
      title: string;
      action?: {
        schemaVersion: 1;
        input: "text";
        output: "text";
        permissions: Permission[];
        effect: "read" | "write";
      };
    }[];
  };
  wasm: string;
  sha256: string;
};
export type Permission = Extension["manifest"]["permissions"][number];
export type Hardware = {
  os: string;
  arch: string;
  workers: number;
  displays: number;
  availableMiB: number | null;
  totalMiB: number | null;
};
export const limit: 65536;
export function validate(manifest: unknown): void;
export function describeActions(
  manifest: Extension["manifest"],
): import("../src/ui/agent-types").ActionDescriptor[];
export function commandPermissions(
  manifest: Extension["manifest"],
  command: string,
  approved?: Permission[],
): Permission[];
export function digest(bytes: Uint8Array): Promise<string>;
export function inspect(pack: Extension): Promise<WebAssembly.Module>;
export function execute(
  pack: Extension,
  command: string,
  text: string,
  hardware: Hardware | undefined,
  state: string,
  approved?: Permission[],
): Promise<{ text: string; state?: string }>;
