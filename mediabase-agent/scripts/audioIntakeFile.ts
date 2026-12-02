import { inspectIntakeCopy } from "../src/audio/audioIntake";

// Parent passes only its own temporary copy.
inspectIntakeCopy(process.argv[2]).then(result => {
  console.log(JSON.stringify(result));
}).catch(() => {
  console.log(JSON.stringify({
    status: "FAILED", reason: "ROUNDTRIP_FAILED",
    metadata: null, roundtrip: null
  }));
  process.exitCode = 1;
});
