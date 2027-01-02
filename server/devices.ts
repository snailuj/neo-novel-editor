// Entry point of `npm run devices -- <command> --state <folder>`.
import { runDevices } from './sign-in/command.ts';

runDevices(process.argv.slice(2), process.env, (line) => { process.stdout.write(`${line}\n`); }).then(
  (code) => { process.exitCode = code; },
  (e: unknown) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
  },
);
