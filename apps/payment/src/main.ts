import { findEnvFile, readEnvFile } from './installation/env-file';
import { isSupervised } from './installation/supervised-process';

/**
 * An installed application has an environment file. The Postral Supervisor
 * (folder `supervisor`) starts this file with its values. Started by hand, the
 * values are used too, but the application cannot restart itself.
 */
if (!isSupervised()) {
    const envFile = findEnvFile();
    if (envFile) Object.assign(process.env, readEnvFile(envFile));
}
// Loaded only now: the modules read the environment while being imported.
void import('./bootstrap').then((m) => m.bootstrap());
