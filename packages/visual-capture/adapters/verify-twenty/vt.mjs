// Runs the worktree's verify-twenty CLI. The checkout's own entry (verify-twenty.mjs) is not used so that one capture
// is a single process tree and its path stays outside this package: tools that pause "capture trees" by command line otherwise see the harness as a second tree.
const lib = process.env.VT_LIB;
if (!lib) throw new Error("VT_LIB must point at the worktree's verify-twenty lib/cli.mts");
const { main } = await import(lib);
process.exitCode = await main(process.argv.slice(2));
