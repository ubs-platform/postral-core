import { findEnvFile } from './installation/env-file';
import { isSupervised } from './installation/supervised-process';
import { Supervisor } from './installation/supervisor';

/**
 * An installed application has an environment file. This process then only
 * supervises: it runs the same file again with the values of that file. In
 * Docker and in development there is no file and the application runs here.
 */
const envFile = isSupervised() ? undefined : findEnvFile();
if (envFile) {
    const supervisor = new Supervisor({ envFile, script: process.argv[1] });
    process.on('SIGINT', () => supervisor.shutdown());
    process.on('SIGTERM', () => supervisor.shutdown());
    supervisor.start();
} else {
    // Loaded only now: the modules read the environment while being imported.
    void import('./bootstrap').then((m) => m.bootstrap());
}
