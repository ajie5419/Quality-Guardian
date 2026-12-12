-- AlterTable
ALTER TABLE `qms_auto_dispatch_rules` ADD COLUMN `responsibilityKey` VARCHAR(224) NULL;

-- CreateIndex
CREATE INDEX `qms_auto_dispatch_responsibility_idx` ON `qms_auto_dispatch_rules`(`isEnabled`, `processId`, `responsibilityKey`);
