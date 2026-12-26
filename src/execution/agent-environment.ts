import type { AgentId } from "../tasks/types.js";

const BASE_ALLOWED_VARIABLES = new Set([
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "HOMEDRIVE",
  "HOMEPATH",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
]);

export function buildAgentEnvironment(
  _agent: AgentId,
  adapterAllowlist: readonly string[] = [],
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const allowed = new Set([
    ...BASE_ALLOWED_VARIABLES,
    ...adapterAllowlist.map((name) => name.toUpperCase()),
  ]);
  const environment = Object.fromEntries(
    Object.entries(source).filter(
      ([name, value]) => value !== undefined && allowed.has(name.toUpperCase()),
    ),
  );
  environment.GIT_TERMINAL_PROMPT = "0";
  environment.GCM_INTERACTIVE = "Never";
  return environment;
}
