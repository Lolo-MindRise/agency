// Shared types for the guard.

/** warn stops nothing. trip sets the tripwire, which stops every agent of the project. */
export type Decision = 'warn' | 'ask' | 'deny' | 'trip';

/** One rule's verdict on a tool call. The guard never returns allow. */
export interface Finding {
  rule: string;
  decision: Decision;
  message: string;
  /** Who reads a warning; Manuel unless it says otherwise. */
  to?: 'claude';
}

/** What the guard knows about its surroundings, read once per call. */
export interface GuardEnv {
  home: string;
  projectDir: string;
  stateDir: string;
  env: NodeJS.ProcessEnv;
}
