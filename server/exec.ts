import { execFile } from "node:child_process";

export type ExecFileFn = (
  file: string,
  args: string[],
  options: {
    timeout: number;
    maxBuffer: number;
    cwd?: string;
    input?: string;
    env?: NodeJS.ProcessEnv;
  },
) => Promise<{ stdout: string }>;

/** No shell: the command and its argv are fixed here and never contain client data. */
export const realExecFile: ExecFileFn = (file, args, options) =>
  new Promise((resolve, reject) => {
    const { input, ...rest } = options;
    const child = execFile(file, args, rest, (err, stdout, stderr) =>
      err
        ? reject(
            Object.assign(err, {
              stdout: String(stdout),
              stderr: String(stderr),
            }),
          )
        : resolve({ stdout: String(stdout) }),
    );
    // An open stdin pipe makes `claude -p` wait for EOF; nothing here reads it otherwise.
    // A child that exits first raises EPIPE here; the callback above already reports the outcome.
    child.stdin?.on("error", () => {});
    child.stdin?.end(input ?? "");
  });
