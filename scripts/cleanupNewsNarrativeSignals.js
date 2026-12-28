// Historical destructive global cleanup is intentionally retired.
// No database import, connection or mutation.
console.error(JSON.stringify({
 ok:false,code:"NI12_DESTRUCTIVE_CLEANUP_RETIRED",
 message:"Preserve historical news and its references. Any cleanup requires a separately reviewed, firm-scoped plan.",
 database_writes:0
}));
process.exitCode=1;
