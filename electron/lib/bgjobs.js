// Persistence for background-study jobs: a single JSON file in the user-data
// directory, written atomically. The renderer owns the runtime state; this
// is just the disk it rests on between launches.
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

function jobsFile() {
  return path.join(app.getPath('userData'), 'background-jobs.json');
}

export function readJobs() {
  try {
    const raw = JSON.parse(fs.readFileSync(jobsFile(), 'utf8'));
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export function writeJobs(jobs) {
  const file = jobsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(jobs, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return true;
}
