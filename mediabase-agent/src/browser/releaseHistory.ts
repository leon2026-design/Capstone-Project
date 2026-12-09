import { promises as fs } from "node:fs";
import { dirname } from "node:path";

export type ReleaseOutcome = "CONFIRMED" | "REJECTED" | "NOT_SENT";
export type ReleaseEntry = {
  id: string;
  artist: string;
  title: string;
  fileName: string;
  openedAt: string;
  submittedAt?: string;
  outcome?: ReleaseOutcome;
  confirmation?: string;
  audioHash?: string;
};

export function createReleaseHistory(path: string) {
  let pending: Promise<unknown> = Promise.resolve();
  async function read(): Promise<ReleaseEntry[]> {
    try { return JSON.parse(await fs.readFile(path, "utf8")); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  function update(change: (entries: ReleaseEntry[]) => void) {
    const task = pending.then(async () => {
      const entries = await read();
      change(entries);
      await fs.mkdir(dirname(path), { recursive: true, mode: 0o700 });
      const temporary = path + ".next";
      await fs.writeFile(temporary, JSON.stringify(entries), { mode: 0o600 });
      await fs.rename(temporary, path);
    });
    pending = task.catch(() => undefined);
    return task;
  }

  function find(entries: ReleaseEntry[], id: string) {
    const entry = entries.find(item => item.id === id);
    if (!entry) throw Error("UNKNOWN_RELEASE");
    return entry;
  }

  return {
    async list() { await pending; return (await read()).slice(-100).reverse(); },
    open(entry: ReleaseEntry) { return update(entries => entries.push(entry)); },
    beginSubmit(id: string, audioHash: string) {
      return update(entries => {
        if (entries.some(entry => entry.audioHash === audioHash && entry.submittedAt && entry.outcome !== "REJECTED")) {
          throw Error("LIVE_SUBMISSION_ALREADY_ATTEMPTED");
        }
        const entry = find(entries, id);
        entry.audioHash = audioHash;
        entry.submittedAt = new Date().toISOString();
      });
    },
    discard(id: string) {
      return update(entries => {
        const index = entries.findIndex(item => item.id === id && !item.submittedAt && !item.outcome);
        if (index >= 0) entries.splice(index, 1);
      });
    },
    attempted(id: string, submittedAt: string) {
      return update(entries => {
        const entry = find(entries, id);
        entry.submittedAt = submittedAt;
        delete entry.outcome;
        delete entry.confirmation;
      });
    },
    resolve(id: string, outcome: ReleaseOutcome, confirmation: string) {
      return update(entries => {
        const entry = find(entries, id);
        if (entry.submittedAt && outcome === "NOT_SENT") throw Error("UPLOAD_ATTEMPT_OBSERVED");
        entry.outcome = outcome;
        entry.confirmation = confirmation;
      });
    }
  };
}
