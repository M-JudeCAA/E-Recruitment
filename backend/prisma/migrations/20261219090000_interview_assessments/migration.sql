-- The final interview split into named assessments (15 Dec 2026).
ALTER TABLE `InterviewPanel` ADD COLUMN `assessments` JSON NULL;
ALTER TABLE `InterviewRound` ADD COLUMN `assessmentMarks` JSON NULL;

-- The single competency assessment becomes the first named assessment.
UPDATE `InterviewPanel` SET `assessments` = JSON_ARRAY(JSON_OBJECT('id', 'competency', 'label', 'Competency assessment', 'weight', `competencyWeight`)) WHERE `competencyWeight` > 0;
UPDATE `InterviewPanel` SET `assessments` = JSON_ARRAY() WHERE `competencyWeight` = 0;
UPDATE `InterviewRound` SET `assessmentMarks` = JSON_OBJECT('competency', JSON_OBJECT('mark', `competencyScore`, 'sheetUrl', `competencySheetUrl`, 'sheetName', `competencySheetName`, 'byStaffId', `competencyRecordedById`, 'at', DATE_FORMAT(`competencyRecordedAt`, '%Y-%m-%dT%H:%i:%s.000Z'))) WHERE `competencyScore` IS NOT NULL;
