import { Injectable } from '@nestjs/common';
import { E5NestClient } from '@ubs-platform/microservice-setup-util';
import { firstValueFrom, timeout } from 'rxjs';
import {
    SUPERVISED_RESTART_TOKEN,
    SUPERVISED_RUN_ID,
} from './supervised-process';

const TIMEOUT_MS = 10_000;

/** Talks to the supervisor of this process over Engine5. */
@Injectable()
export class SupervisorClient {
    /**
     * Resolves when the supervisor has accepted. A request and not an event:
     * an event without a listener would be lost without an error.
     */
    async restart(): Promise<void> {
        if (process.env.NX_MICROSERVICE_TYPE !== 'ENGINE5') {
            throw new Error('The supervisor can only be reached over Engine5');
        }
        // Shares the connection of the other clients in this process.
        const client = new E5NestClient({
            host: process.env.E5_HOST || 'localhost',
            port: process.env.E5_PORT || 3535,
        });
        const answer = await firstValueFrom(
            client
                .send<{ accepted?: boolean }>(
                    `postral/supervisor/${process.env[SUPERVISED_RUN_ID]}/restart`,
                    {
                        token: process.env[SUPERVISED_RESTART_TOKEN],
                        // Without a connection the client can send it later,
                        // when the user has already been told that it failed.
                        expiresAt: Date.now() + TIMEOUT_MS,
                    },
                )
                .pipe(timeout(TIMEOUT_MS)),
        );
        if (!answer?.accepted) throw new Error('The supervisor refused');
    }
}
