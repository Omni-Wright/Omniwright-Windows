export type Extension = {
  manifest: {
    api: 1;
    id: string;
    name: string;
    version: string;
    permissions: ("hardware.read" | "storage.local")[];
    commands: { id: string; title: string }[];
  };
  wasm: string;
  sha256: string;
};
export function inspect(pack: Extension): Promise<WebAssembly.Module>;
export function execute(
  pack: Extension,
  command: string,
  text: string,
  hardware: unknown,
  state: string,
): Promise<{ text: string; state?: string }>;
