import { startAudioIntake } from "../src/browser/audioIntakeServer";

startAudioIntake().then(app => {
  console.log(`Audio / Mediabase local intake: ${app.origin}`);
  console.log("Open that address on this computer. Select files or a folder, then click Inspect selected audio.");
  console.log("Temporary local copies only. Explicit local review and mock form filling only. No paid APIs, Google writes or submissions. Ctrl+C to stop.");
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    console.log("Stopping after the current file finishes and temporary copies are removed...");
    app.close().catch(() => { process.exitCode = 1; });
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}).catch(() => {
  console.error("Could not start local audio intake on 127.0.0.1:4318. Check whether another intake is already running.");
  process.exitCode = 1;
});
