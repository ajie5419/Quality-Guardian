-- AlterTable
ALTER TABLE `qms_auto_dispatch_rules` ADD COLUMN `isAutoApprovalEnabled` BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE `master_parts` ADD COLUMN `autoDispatchRuleId` VARCHAR(191) NULL;
