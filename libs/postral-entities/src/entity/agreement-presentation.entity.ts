import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Bir satış için sunucunun doldurup giriş yapmış kullanıcıya gösterdiği metinler ve
 * kullanıcının bunları onayladığı an. Ödeme bu kayda bağlanır; böylece onay, istemcinin
 * gönderdiği bir bayrağa değil, sunucunun gösterdiği metne ve kaydettiği ana dayanır.
 *
 * `presentedIp` / `acceptedIp` kişisel veri olduğundan CryptionUtil ile şifreli saklanır.
 */
@Entity()
@Index(['userId'])
export class AgreementPresentation {
    @PrimaryGeneratedColumn('uuid')
    id!: string;

    @Column({ length: 64 })
    userId!: string;

    @Column({ length: 64 })
    customerAccountId!: string;

    /** Kalemler, para birimi ve satış modunun SHA-256 özeti; ödeme aynı satış için başlatılmalı. */
    @Column({ length: 64 })
    saleHash!: string;

    /** Metinlerin doldurulduğu bağlam (JSON); ödeme başlatılırken aynı bağlamla yeniden üretilir. */
    @Column({ type: 'text' })
    context!: string;

    /** Gösterilen metinler (JSON): `{templateId, contentHash}[]` */
    @Column({ type: 'text' })
    documents!: string;

    @Column({ type: 'datetime' })
    presentedAt!: Date;

    @Column({ type: 'varchar', length: 255, nullable: true })
    presentedIp!: string | null;

    @Column({ type: 'varchar', length: 500, nullable: true })
    presentedUserAgent!: string | null;

    @Column({ type: 'datetime', nullable: true })
    acceptedAt!: Date | null;

    @Column({ type: 'varchar', length: 255, nullable: true })
    acceptedIp!: string | null;

    @Column({ type: 'varchar', length: 500, nullable: true })
    acceptedUserAgent!: string | null;

    @Column({ type: 'datetime' })
    expiresAt!: Date;

    /** Gösterim yalnızca bir ödemede kullanılabilir. */
    @Column({ type: 'datetime', nullable: true })
    consumedAt!: Date | null;

    @Column({ type: 'varchar', length: 64, nullable: true })
    paymentId!: string | null;

    @CreateDateColumn()
    createdAt!: Date;
}
