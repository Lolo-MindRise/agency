// Shared types for the guard.

export type Decision = 'ask' | 'deny';

/** One rule's verdict on a tool call. The guard never returns allow. */
export interface Finding {
  rule: string;
  decision: Decision;
  message: string;
}

/** What the guard knows about its surroundings, read once per call. */
export interface GuardEnv {
  home: string;
  projectDir: string;
  stateDir: string;
  env: NodeJS.ProcessEnv;
}
