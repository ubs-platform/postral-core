/** Messages between the supervisor and the application it runs. */
export type ProcessMessage = 'ready' | 'restart' | 'stop';

/** Variables the supervisor sets for the application. */
export const SUPERVISED_ENV_FILE = 'POSTRAL_SUPERVISED_ENV_FILE';
export const SUPERVISED_ENV_DIGEST = 'POSTRAL_SUPERVISED_ENV_DIGEST';
export const SUPERVISED_ROLLED_BACK_AT = 'POSTRAL_SUPERVISED_ROLLED_BACK_AT';

/** Whether this process was started by the supervisor. */
export function isSupervised(): boolean {
    return !!process.env[SUPERVISED_ENV_FILE] && !!process.send;
}

export function sendToSupervisor(message: ProcessMessage): void {
    process.send?.(message);
}

/**
 * Closes the application when the supervisor asks for it or is gone. Messages
 * are used because Windows cannot send a signal that a process can handle.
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
    process.on('message', (message) => {
        if (message === 'stop') stop();
    });
    process.on('disconnect', stop);
    // Ctrl+C reaches both processes.
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
}
