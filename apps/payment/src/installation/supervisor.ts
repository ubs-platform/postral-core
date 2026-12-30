import { ChildProcess, fork } from 'child_process';
import { existsSync, readFileSync } from 'fs';
import { envDigest, readEnvFile, writeEnvFile } from './env-file';
import {
    ProcessMessage,
    SUPERVISED_ENV_DIGEST,
    SUPERVISED_ENV_FILE,
    SUPERVISED_ROLLED_BACK_AT,
} from './supervised-process';

export interface SupervisorOptions {
    envFile: string;
    /** The file to run, normally the started file itself. */
    script: string;
    exit?: (code: number) => void;
    /** How long a requested restart may take before it counts as failed. */
    readyTimeoutMs?: number;
    /** How long the application may take to close. */
    stopTimeoutMs?: number;
}

/**
 * Runs the application with the values of the environment file and starts it
 * again when the application asks for it. If it does not come up after such a
 * restart, the last file that worked is restored: otherwise a wrong database
 * address would also take away the page on which it can be corrected.
 */
export class Supervisor {
    private child?: ChildProcess;
    private readyTimer?: NodeJS.Timeout;
    private restartRequested = false;
    /** From a requested restart until the application is ready. */
    private onTrial = false;
    private shuttingDown = false;
    private rolledBackAt?: string;

    constructor(private readonly options: SupervisorOptions) {}

    get lastGoodFile(): string {
        return `${this.options.envFile}.last-good`;
    }

    get failedFile(): string {
        return `${this.options.envFile}.failed`;
    }

    start(): void {
        const { envFile, script } = this.options;
        // The file wins: an installation has a single place for its settings.
        const values = readEnvFile(envFile);
        const content = readFileSync(envFile, 'utf8');
        const child = fork(script, process.argv.slice(2), {
            env: {
                ...process.env,
                ...values,
                [SUPERVISED_ENV_FILE]: envFile,
                [SUPERVISED_ENV_DIGEST]: envDigest(values),
                [SUPERVISED_ROLLED_BACK_AT]: this.rolledBackAt ?? '',
            },
        });
        this.child = child;
        child.on('message', (message: ProcessMessage) => {
            if (message === 'ready') this.ready(content);
            if (message === 'restart') this.restart();
        });
        child.on('error', (error) =>
            this.log(`Process error: ${String(error)}`),
        );
        child.on('exit', (code) => this.exited(code));

        if (this.onTrial) {
            this.readyTimer = setTimeout(() => {
                this.log('The application did not become ready in time');
                child.kill('SIGKILL');
            }, this.options.readyTimeoutMs ?? 120_000);
        }
    }

    shutdown(): void {
        if (this.shuttingDown) return;
        this.shuttingDown = true;
        this.stopChild();
    }

    private ready(content: string): void {
        clearTimeout(this.readyTimer);
        this.onTrial = false;
        try {
            writeEnvFile(this.lastGoodFile, content);
        } catch (error) {
            this.log(
                `Could not keep a copy of the environment file: ${String(error)}`,
            );
        }
    }

    private restart(): void {
        if (this.restartRequested || this.shuttingDown) return;
        this.log('Restarting with the current environment file');
        this.restartRequested = true;
        this.stopChild();
    }

    private stopChild(): void {
        const child = this.child;
        if (!child) return;
        if (child.connected) child.send('stop', () => undefined);
        const timer = setTimeout(
            () => child.kill('SIGKILL'),
            this.options.stopTimeoutMs ?? 15_000,
        );
        child.once('exit', () => clearTimeout(timer));
    }

    private exited(code: number | null): void {
        clearTimeout(this.readyTimer);
        this.child = undefined;
        if (this.shuttingDown) return this.exit(0);
        if (this.restartRequested) {
            this.restartRequested = false;
            this.rolledBackAt = undefined;
            this.onTrial = true;
            return this.startOrRollBack();
        }
        if (this.onTrial) return this.rollBack();
        // An ordinary crash is left to whatever started this process.
        this.exit(code ?? 1);
    }

    private startOrRollBack(): void {
        try {
            this.start();
        } catch (error) {
            this.log(`Could not start: ${String(error)}`);
            this.rollBack();
        }
    }

    private rollBack(): void {
        // Only once: if the old file does not work either, the cause is elsewhere.
        this.onTrial = false;
        const { envFile } = this.options;
        try {
            if (!existsSync(this.lastGoodFile)) return this.exit(1);
            if (existsSync(envFile)) {
                writeEnvFile(this.failedFile, readFileSync(envFile, 'utf8'));
            }
            writeEnvFile(envFile, readFileSync(this.lastGoodFile, 'utf8'));
            this.log(
                `The restart failed. The previous environment file was restored, the failed one is ${this.failedFile}`,
            );
            this.rolledBackAt = new Date().toISOString();
            this.start();
        } catch (error) {
            this.log(
                `Could not restore the environment file: ${String(error)}`,
            );
            this.exit(1);
        }
    }

    private exit(code: number): void {
        (this.options.exit ?? process.exit)(code);
    }

    private log(message: string): void {
        console.log(`[Supervisor] ${message}`);
    }
}
