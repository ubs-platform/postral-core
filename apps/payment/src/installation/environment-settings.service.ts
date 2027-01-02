import {
    BadRequestException,
    ConflictException,
    Injectable,
    Logger,
    ServiceUnavailableException,
} from '@nestjs/common';
import type { EnvironmentSettingsDTO } from '@tk-postral/payment-common';
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import { isAllInOne } from '../all-in-one';
import {
    changeEnvContent,
    envDigest,
    readEnvFile,
    writeEnvFile,
} from './env-file';
import { EDITABLE_VARIABLES, invalidValue } from './environment-variables';
import {
    isSupervised,
    SUPERVISED_ENV_DIGEST,
    SUPERVISED_ENV_FILE,
    SUPERVISED_ROLLED_BACK_AT,
} from './supervised-process';
import { SupervisorClient } from './supervisor-client';

@Injectable()
export class EnvironmentSettingsService {
    private readonly logger = new Logger(EnvironmentSettingsService.name);
    private readonly instanceId = randomUUID();

    constructor(private readonly supervisor: SupervisorClient) {}

    status(): EnvironmentSettingsDTO {
        if (!this.available()) return { available: false };
        const values = readEnvFile(this.envFile());
        return {
            available: true,
            instanceId: this.instanceId,
            restartRequired:
                envDigest(values) !== process.env[SUPERVISED_ENV_DIGEST],
            rolledBackAt: process.env[SUPERVISED_ROLLED_BACK_AT] || undefined,
            variables: Object.entries(EDITABLE_VARIABLES).map(
                ([name, type]) => ({
                    name,
                    type,
                    value: type === 'secret' ? undefined : (values[name] ?? ''),
                    isSet: !!values[name],
                }),
            ),
        };
    }

    update(input: unknown, userId: string): EnvironmentSettingsDTO {
        this.requireAvailable();
        const changes = this.checkedChanges(input);
        if (Object.keys(changes).length) {
            const path = this.envFile();
            let content: string;
            try {
                content = changeEnvContent(readFileSync(path, 'utf8'), changes);
            } catch (error) {
                throw new BadRequestException((error as Error).message);
            }
            writeEnvFile(path, content);
            // Names only: the values can be secrets.
            this.logger.log(
                `User ${userId} changed ${Object.keys(changes).join(', ')}`,
            );
        }
        return this.status();
    }

    /** The supervisor waits a moment, so that the response can be sent. */
    async restart(userId: string): Promise<void> {
        this.requireAvailable();
        this.logger.log(`User ${userId} requested a restart`);
        try {
            await this.supervisor.restart();
        } catch (error) {
            this.logger.error(`Could not restart: ${String(error)}`);
            throw new ServiceUnavailableException(
                'The supervisor did not accept the restart',
            );
        }
    }

    private checkedChanges(input: unknown): Record<string, string | null> {
        const values = (input as { values?: unknown } | undefined)?.values;
        if (!values || typeof values !== 'object' || Array.isArray(values)) {
            throw new BadRequestException('values must be an object');
        }
        const changes: Record<string, string | null> = {};
        for (const [name, value] of Object.entries(values)) {
            if (!Object.keys(EDITABLE_VARIABLES).includes(name)) {
                throw new BadRequestException(`${name} cannot be changed here`);
            }
            if (value === null || value === '') {
                changes[name] = null;
                continue;
            }
            const problem = invalidValue(EDITABLE_VARIABLES[name], value);
            if (problem) throw new BadRequestException(`${name} ${problem}`);
            changes[name] = value as string;
        }
        return changes;
    }

    private available(): boolean {
        return isAllInOne() && isSupervised();
    }

    private requireAvailable(): void {
        if (!this.available()) {
            throw new ConflictException(
                'The environment of this installation cannot be changed here',
            );
        }
    }

    private envFile(): string {
        return process.env[SUPERVISED_ENV_FILE]!;
    }
}
