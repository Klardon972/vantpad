-- Minimale ESX-Legacy-Datenbank (Tabellenstruktur wie es_extended 1.10) mit Testdaten
CREATE TABLE IF NOT EXISTS `users` (
  `identifier` varchar(60) NOT NULL,
  `accounts` longtext DEFAULT NULL,
  `group` varchar(50) DEFAULT 'user',
  `inventory` longtext DEFAULT NULL,
  `job` varchar(20) DEFAULT 'unemployed',
  `job_grade` int(11) DEFAULT 0,
  `loadout` longtext DEFAULT NULL,
  `metadata` longtext DEFAULT NULL,
  `position` longtext DEFAULT NULL,
  `firstname` varchar(16) DEFAULT NULL,
  `lastname` varchar(16) DEFAULT NULL,
  `dateofbirth` varchar(10) DEFAULT NULL,
  `sex` varchar(1) DEFAULT NULL,
  `height` int(11) DEFAULT NULL,
  `skin` longtext DEFAULT NULL,
  `status` longtext DEFAULT NULL,
  `is_dead` tinyint(1) DEFAULT 0,
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `disabled` tinyint(1) DEFAULT 0,
  `phone_number` varchar(20) DEFAULT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  PRIMARY KEY (`identifier`),
  UNIQUE KEY `id` (`id`)
);

CREATE TABLE IF NOT EXISTS `jobs` (
  `name` varchar(50) NOT NULL,
  `label` varchar(50) DEFAULT NULL,
  `whitelisted` tinyint(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (`name`)
);

CREATE TABLE IF NOT EXISTS `job_grades` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `job_name` varchar(50) DEFAULT NULL,
  `grade` int(11) NOT NULL,
  `name` varchar(50) NOT NULL,
  `label` varchar(50) NOT NULL,
  `salary` int(11) NOT NULL,
  `skin_male` longtext NOT NULL,
  `skin_female` longtext NOT NULL,
  PRIMARY KEY (`id`)
);

CREATE TABLE IF NOT EXISTS `owned_vehicles` (
  `owner` varchar(60) NOT NULL,
  `plate` varchar(12) NOT NULL,
  `vehicle` longtext DEFAULT NULL,
  `type` varchar(20) NOT NULL DEFAULT 'car',
  `job` varchar(20) DEFAULT NULL,
  `stored` tinyint(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (`plate`)
);

CREATE TABLE IF NOT EXISTS `licenses` (
  `type` varchar(60) NOT NULL,
  `label` varchar(60) NOT NULL,
  PRIMARY KEY (`type`)
);

CREATE TABLE IF NOT EXISTS `user_licenses` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `type` varchar(60) NOT NULL,
  `owner` varchar(60) NOT NULL,
  PRIMARY KEY (`id`)
);

INSERT IGNORE INTO `jobs` VALUES
 ('unemployed','Arbeitslos',0),('police','LSPD',1),('ambulance','Rettungsdienst',1),
 ('mechanic','Mechaniker',1),('doj','Justiz',1),('taxi','Taxi',0);

INSERT IGNORE INTO `job_grades` (job_name,grade,name,label,salary,skin_male,skin_female) VALUES
 ('unemployed',0,'unemployed','Arbeitslos',200,'{}','{}'),
 ('police',0,'recruit','Anwärter',500,'{}','{}'),
 ('police',1,'officer','Polizeimeister',700,'{}','{}'),
 ('police',2,'sergeant','Polizeiobermeister',900,'{}','{}'),
 ('police',3,'lieutenant','Kommissar',1100,'{}','{}'),
 ('police',4,'boss','Polizeipräsident',1500,'{}','{}'),
 ('ambulance',0,'ambulance','Rettungssanitäter',500,'{}','{}'),
 ('ambulance',1,'doctor','Notarzt',800,'{}','{}'),
 ('ambulance',2,'chief_doctor','Oberarzt',1000,'{}','{}'),
 ('ambulance',3,'boss','Ärztlicher Direktor',1300,'{}','{}'),
 ('mechanic',0,'recrue','Azubi',300,'{}','{}'),
 ('mechanic',1,'novice','Geselle',450,'{}','{}'),
 ('mechanic',2,'boss','Meister',800,'{}','{}'),
 ('doj',0,'clerk','Justizangestellter',600,'{}','{}'),
 ('doj',1,'judge','Richter',1200,'{}','{}'),
 ('doj',2,'boss','Oberrichter',1600,'{}','{}'),
 ('taxi',0,'driver','Fahrer',300,'{}','{}');

INSERT IGNORE INTO `licenses` VALUES ('dmv','Theorieprüfung'),('drive','Führerschein Klasse B'),('drive_truck','Führerschein Klasse C'),('weapon','Waffenschein');

INSERT IGNORE INTO `users` (identifier,`group`,job,job_grade,firstname,lastname,dateofbirth,sex,height,phone_number) VALUES
 ('char1:aaaa1111','admin','police',4,'Konstantin','Berger','1990-04-12','m',184,'555-0101'),
 ('char1:bbbb2222','user','police',1,'Lena','Hoffmann','1996-09-03','f',168,'555-0102'),
 ('char1:cccc3333','user','ambulance',2,'Jonas','Weber','1988-01-22','m',179,'555-0103'),
 ('char1:dddd4444','user','mechanic',0,'Mia','Schulz','2000-06-30','f',171,'555-0104'),
 ('char1:eeee5555','user','unemployed',0,'Tim','Krause','1979-11-11','m',190,'555-0105'),
 ('char1:ffff6666','user','doj',1,'Sarah','Neumann','1985-02-14','f',165,'555-0106');

INSERT IGNORE INTO `owned_vehicles` (owner,plate,vehicle,type) VALUES
 ('char1:aaaa1111','LS 4021','{"model":-344943009}','car'),
 ('char1:eeee5555','KRA 77','{"model":1123216662}','car'),
 ('char1:dddd4444','MIA 2000','{"model":-1130810103}','car');

INSERT IGNORE INTO `user_licenses` (type,owner) VALUES ('drive','char1:aaaa1111'),('dmv','char1:aaaa1111'),('drive','char1:eeee5555'),('weapon','char1:aaaa1111');
