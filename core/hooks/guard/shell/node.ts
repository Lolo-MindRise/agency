// How node reads its command line (node 26), shared by the analyzer, the protected commands
// (R4) and the file targets (N3). A missing option here makes the guard read its value as
// the script. tests/guard/options.test.ts compares the list with the installed node.

/** Options that take a value, attached with = or as the next word. */
export const NODE_VALUES: readonly string[] = [
  '-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions', '--input-type',
  '--env-file', '--env-file-if-exists', '--title', '--run',
  // the test and benchmark runners
  '--test-concurrency', '--test-coverage-branches', '--test-coverage-exclude', '--test-coverage-functions',
  '--test-coverage-include', '--test-coverage-lines', '--test-global-setup', '--test-isolation',
  '--experimental-test-isolation', '--test-name-pattern', '--test-random-seed', '--test-reporter',
  '--test-reporter-destination', '--test-rerun-failures', '--test-shard', '--test-skip-pattern', '--test-timeout',
  '--experimental-test-tag-filter', '--bench-isolation', '--bench-name-pattern', '--bench-reporter',
  '--bench-reporter-destination', '--bench-samples', '--bench-warmup', '--watch-kill-signal', '--watch-path',
  // reports, profiles and traces
  '--cpu-prof-dir', '--cpu-prof-interval', '--cpu-prof-name', '--heap-prof-dir', '--heap-prof-interval',
  '--heap-prof-name', '--heapsnapshot-near-heap-limit', '--heapsnapshot-signal', '--diagnostic-dir', '--redirect-warnings',
  '--report-dir', '--report-directory', '--report-filename', '--report-signal', '--trace-event-categories',
  '--trace-event-file-pattern', '--trace-require-module', '--localstorage-file', '--tls-keylog',
  // the rest
  '--allow-fs-read', '--allow-fs-write', '--build-sea', '--build-snapshot-config', '--debug-port', '--disable-proto',
  '--disable-warning', '--dns-result-order', '--experimental-package-map', '--experimental-sea-config', '--icu-data-dir',
  '--inspect-port', '--inspect-publish-uid', '--max-http-header-size', '--max-old-space-size-percentage',
  '--network-family-autoselection-attempt-timeout', '--openssl-config', '--process-timeout', '--secure-heap',
  '--secure-heap-min', '--snapshot-blob', '--tls-cipher-list', '--unhandled-rejections', '--use-largepages',
  '--v8-pool-size', '--vfs-load',
];

/** Options of the other TypeScript runners (tsx, ts-node...). */
export const RUNNER_VALUES: readonly string[] = [...NODE_VALUES, '--tsconfig'];

/** Options whose value is code node loads: checked like a script. */
export const NODE_LOADS: readonly string[] = [
  '-r', '--require', '--import', '--loader', '--experimental-loader', '--test-reporter', '--bench-reporter',
];

/** Options whose value names a file node writes. */
export const NODE_WRITES: readonly string[] = [
  '--test-reporter-destination', '--bench-reporter-destination', '--test-rerun-failures', '--redirect-warnings', '--tls-keylog',
];
