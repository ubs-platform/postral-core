const MAX_USER_AGENT_LENGTH = 500;

export interface ClientInfo {
    ipAddress?: string;
    userAgent?: string;
}

interface RequestLike {
    headers: Record<string, string | string[] | undefined>;
    ip?: string;
}

function header(req: RequestLike, name: string): string | undefined {
    const value = req.headers[name];
    return (Array.isArray(value) ? value[value.length - 1] : value)?.trim() || undefined;
}

/**
 * İsteği yapan istemcinin IP adresi ve tarayıcı bilgisi.
 *
 * Giriş nginx'i (tetakent-entry) `X-Real-IP`'yi bağlantının gerçek adresiyle
 * (`$remote_addr`) ezer; bu yüzden önce o okunur. `X-Forwarded-For`'un ilk değeri
 * istemcinin kendi yazabildiği bir değerdir, bu yüzden yalnızca son değeri (giriş
 * nginx'inin eklediği adres) kullanılır.
 */
export function readClientInfo(req: RequestLike): ClientInfo {
    const forwarded = header(req, 'x-forwarded-for')?.split(',').map((part) => part.trim()).filter(Boolean);
    const ipAddress = header(req, 'x-real-ip') || forwarded?.[forwarded.length - 1] || req.ip || undefined;
    const userAgent = header(req, 'user-agent')?.slice(0, MAX_USER_AGENT_LENGTH);
    return { ipAddress, userAgent };
}
