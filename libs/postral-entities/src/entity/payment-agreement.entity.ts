import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * Alıcının ödeme öncesinde onayladığı satış metninin değişmez kopyası. Şablon
 * sonradan değişse de alıcının gördüğü metin buradan aynen geri getirilir.
 * `content` alıcı/satıcı bilgileri içerdiği için CryptionUtil ile şifreli saklanır;
 * `contentHash` şifresiz içeriğin SHA-256 özetidir.
 */
@Entity()
@Index(['paymentId'])
export class PaymentAgreement {
    @PrimaryGeneratedColumn('uuid')
    id!: string;

    @Column({ length: 64 })
    paymentId!: string;

    @Column({ length: 64 })
    templateId!: string;

    @Column({ length: 64 })
    key!: string;

    @Column({ length: 200 })
    title!: string;

    @Column({ type: 'int' })
    templateVersion!: number;

    @Column({ length: 10 })
    locale!: string;

    @Column({ type: 'varchar', length: 64, nullable: true })
    sellerAccountId!: string | null;

    @Column({ type: 'mediumtext' })
    content!: string;

    @Column({ length: 64 })
    contentHash!: string;

    @Column({ type: 'datetime' })
    acceptedAt!: Date;

    /** Onayın verildiği gösterim (`AgreementPresentation`); kim/ne zaman/nereden bilgisi oradadır. */
    @Column({ type: 'varchar', length: 64, nullable: true })
    presentationId!: string | null;

    @Column({ type: 'varchar', length: 64, nullable: true })
    userId!: string | null;

    @CreateDateColumn()
    createdAt!: Date;
}
