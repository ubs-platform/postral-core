import {
    existsSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Supervisor } from './supervisor';

/** Stands in for the application; MODE in the file decides how it starts. */
const APP = `
const fs = require('fs');
const log = (t) => fs.appendFileSync(process.env.LOG, t + '\\n');
log('start ' + process.env.MODE + ' ' + !!process.env.POSTRAL_SUPERVISED_ROLLED_BACK_AT);
process.on('message', (m) => { if (m === 'stop') { log('stop'); process.exit(0); } });
process.on('disconnect', () => process.exit(0));
if (process.env.MODE === 'crash') process.exit(3);
if (process.env.MODE !== 'hang') process.send('ready');
const timer = setInterval(() => {
    if (!fs.existsSync(process.env.LOG + '.do')) return;
    const what = fs.readFileSync(process.env.LOG + '.do', 'utf8');
    fs.unlinkSync(process.env.LOG + '.do');
    if (what === 'restart') process.send('restart'); else process.exit(7);
}, 10);
`;

describe('Supervisor', () => {
    let dir: string;
    let envFile: string;
    let supervisor: Supervisor;
    let exit: jest.Mock;

    const write = (mode: string) =>
        writeFileSync(envFile, `MODE=${mode}\nLOG=${join(dir, 'log')}\n`);
    const ask = (what: string) => writeFileSync(join(dir, 'log.do'), what);
    const log = () =>
        existsSync(join(dir, 'log'))
            ? readFileSync(join(dir, 'log'), 'utf8').trim().split('\n')
            : [];
    const until = async (check: () => boolean) => {
        for (let i = 0; i < 400 && !check(); i++) {
            await new Promise((r) => setTimeout(r, 20));
        }
        expect(log().concat(check() ? [] : ['TIMEOUT'])).toEqual(log());
    };

    beforeEach(() => {
        jest.spyOn(console, 'log').mockImplementation(() => undefined);
        dir = mkdtempSync(join(tmpdir(), 'postral-supervisor-'));
        envFile = join(dir, 'postral.env');
        writeFileSync(join(dir, 'app.js'), APP);
        exit = jest.fn();
        supervisor = new Supervisor({
            envFile,
            script: join(dir, 'app.js'),
            exit,
            readyTimeoutMs: 700,
        });
    });

    afterEach(async () => {
        if (!exit.mock.calls.length) {
            supervisor.shutdown();
            await until(() => exit.mock.calls.length > 0);
        }
        rmSync(dir, { recursive: true });
        jest.restoreAllMocks();
    });

    const startWith = async (mode: string) => {
        write(mode);
        supervisor.start();
        await until(() => existsSync(supervisor.lastGoodFile));
    };

    it('starts again with the changed file', async () => {
        await startWith('one');
        write('two');
        ask('restart');
        await until(() => log().includes('start two false'));
        await until(() =>
            readFileSync(supervisor.lastGoodFile, 'utf8').includes('two'),
        );
        expect(log()).toEqual(['start one false', 'stop', 'start two false']);
        expect(exit).not.toHaveBeenCalled();
    });

    it.each(['crash', 'hang'])(
        'restores the previous file when the new one makes it %s',
        async (mode) => {
            await startWith('one');
            write(mode);
            ask('restart');
            await until(() => log().includes('start one true'));
            expect(readFileSync(envFile, 'utf8')).toContain('MODE=one');
            expect(readFileSync(supervisor.failedFile, 'utf8')).toContain(
                `MODE=${mode}`,
            );
            expect(exit).not.toHaveBeenCalled();
        },
    );

    it('does not restore anything when the first start fails', async () => {
        write('crash');
        supervisor.start();
        await until(() => exit.mock.calls.length > 0);
        expect(exit).toHaveBeenCalledWith(3);
        expect(readFileSync(envFile, 'utf8')).toContain('MODE=crash');
    });

    it('ends with the application when that crashes later', async () => {
        await startWith('one');
        ask('crash');
        await until(() => exit.mock.calls.length > 0);
        expect(exit).toHaveBeenCalledWith(7);
        expect(log()).toEqual(['start one false']);
    });

    it('stops the application when it is stopped itself', async () => {
        await startWith('one');
        supervisor.shutdown();
        await until(() => exit.mock.calls.length > 0);
        expect(exit).toHaveBeenCalledWith(0);
        expect(log()).toEqual(['start one false', 'stop']);
    });
});
