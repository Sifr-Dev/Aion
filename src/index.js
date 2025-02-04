// Aion prototype entry point (the runtime).
const arg = process.argv[2];
if (arg === "--version") {
  console.log("Aion 0.1.0-proto");
} else {
  console.log("Aion: prototype ready");
}
