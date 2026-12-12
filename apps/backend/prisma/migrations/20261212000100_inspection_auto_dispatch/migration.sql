-- AlterTable
ALTER TABLE `qms_inspection_requests` ADD COLUMN `dispatchHistory` JSON NULL;

-- CreateTable
CREATE TABLE `qms_auto_dispatch_settings` (
    `id` VARCHAR(191) NOT NULL,
    `isEnabled` BOOLEAN NOT NULL DEFAULT false,
    `version` INTEGER NOT NULL DEFAULT 0,
    `updatedBy` VARCHAR(191) NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `qms_auto_dispatch_rules` (
    `id` VARCHAR(191) NOT NULL,
    `processId` VARCHAR(191) NULL,
    `teamId` VARCHAR(191) NULL,
    `inspectorId` VARCHAR(191) NOT NULL,
    `isEnabled` BOOLEAN NOT NULL DEFAULT true,
    `remark` VARCHAR(300) NULL,
    `createdBy` VARCHAR(191) NOT NULL,
    `updatedBy` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `qms_auto_dispatch_rules_isEnabled_processId_teamId_idx`(`isEnabled`, `processId`, `teamId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
