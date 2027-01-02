/** Variables the Postral Supervisor (folder `supervisor`) sets. */
export const SUPERVISED_ENV_FILE = 'POSTRAL_SUPERVISED_ENV_FILE';
export const SUPERVISED_ENV_DIGEST = 'POSTRAL_SUPERVISED_ENV_DIGEST';
export const SUPERVISED_ROLLED_BACK_AT = 'POSTRAL_SUPERVISED_ROLLED_BACK_AT';
export const SUPERVISED_RUN_ID = 'POSTRAL_SUPERVISED_RUN_ID';
export const SUPERVISED_RESTART_TOKEN = 'POSTRAL_SUPERVISED_RESTART_TOKEN';

/** Whether this process was started by the supervisor. */
export function isSupervised(): boolean {
    return (
        !!process.env[SUPERVISED_ENV_FILE] && !!process.env[SUPERVISED_RUN_ID]
    );
}

/**
 * Closes the application when the supervisor asks for it or is gone. Both end
 * the standard input, to which nothing is ever written. Windows cannot send a
 * signal that a process can handle.
 */
export function stopWithSupervisor(
    close: () => Promise<unknown>,
    timeoutMs = 10_000,
): void {
    let stopping = false;
    const stop = () => {
        if (stopping) return;
        stopping = true;
        const exit = () => process.exit(0);
        setTimeout(exit, timeoutMs);
        close().then(exit, exit);
    };
    process.stdin.on('end', stop);
    process.stdin.on('error', stop);
    process.stdin.resume();
    // Ctrl+C reaches both processes.
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
}
