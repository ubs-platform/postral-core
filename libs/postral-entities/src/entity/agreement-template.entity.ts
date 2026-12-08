import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    PrimaryGeneratedColumn,
    UpdateDateColumn,
} from 'typeorm';

export type AgreementTemplateStatusType = 'DRAFT' | 'IN_REVIEW' | 'PUBLISHED' | 'ARCHIVED';

/**
 * Satış öncesi yasal metin şablonunun bir sürümü. Kapsam; key + locale +
 * entityGroup + entityName + sellerAccountId birleşimidir. Bir kapsamda en fazla
 * bir PUBLISHED kayıt bulunur (AgreementTemplateService yayımlarken garanti eder).
 */
@Entity()
@Index(['key', 'locale', 'status'])
export class AgreementTemplate {
    @PrimaryGeneratedColumn('uuid')
    id!: string;

    @Column({ length: 64 })
    key!: string;

    @Column({ length: 200 })
    title!: string;

    @Column({ length: 10, default: 'tr-tr' })
    locale!: string;

    @Column({ type: 'varchar', length: 100, nullable: true })
    entityGroup!: string | null;

    @Column({ type: 'varchar', length: 100, nullable: true })
    entityName!: string | null;

    @Column({ type: 'varchar', length: 64, nullable: true })
    sellerAccountId!: string | null;

    @Column({ type: 'mediumtext' })
    content!: string;

    @Column({ length: 12, default: 'DRAFT' })
    status!: AgreementTemplateStatusType;

    @Column({ type: 'int', nullable: true })
    version!: number | null;

    @Column({ type: 'datetime', nullable: true })
    publishedAt!: Date | null;

    /** Satıcı taslağı incelemeye gönderdiğinde atanır. */
    @Column({ type: 'datetime', nullable: true })
    submittedAt!: Date | null;

    /** Yöneticinin taslağı geri gönderirken bıraktığı not. */
    @Column({ type: 'varchar', length: 1000, nullable: true })
    reviewNote!: string | null;

    @CreateDateColumn()
    createdAt!: Date;

    @UpdateDateColumn()
    updatedAt!: Date;
}
