export type EnvironmentVariableType = 'text' | 'number' | 'boolean' | 'secret';

export class EnvironmentVariableDTO {
    name!: string;
    type!: EnvironmentVariableType;
    /** Never filled for secrets. */
    value?: string;
    /** Whether the environment file has a non-empty value. */
    isSet!: boolean;
}

export class EnvironmentSettingsDTO {
    /** False when the application was not started from an environment file, for example in Docker. */
    available!: boolean;
    /** Changes whenever the application is started again. */
    instanceId?: string;
    /** Whether the file has values the running application does not use yet. */
    restartRequired?: boolean;
    /** Set when the last requested restart failed and the previous file was restored. */
    rolledBackAt?: string;
    variables?: EnvironmentVariableDTO[];
}

export class EnvironmentSettingsUpdateDTO {
    /** Only the variables to change. `null` or an empty text removes the variable from the file. */
    values!: Record<string, string | null>;
}
