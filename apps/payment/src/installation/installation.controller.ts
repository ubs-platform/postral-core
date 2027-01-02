import { Controller, Get, NotFoundException } from '@nestjs/common';
import { isSupervised, SUPERVISED_RUN_ID } from './supervised-process';

@Controller('installation')
export class InstallationController {
    /**
     * Tells the supervisor that the process it started is the one that answers.
     * Public: the ID is random and allows nothing without the restart token.
     */
    @Get('run')
    run(): string {
        if (!isSupervised()) throw new NotFoundException();
        return process.env[SUPERVISED_RUN_ID]!;
    }
}
