-- Minimale QBCore-Datenbank (Struktur wie qb-core/qbcore.sql). Jobs stehen bei QBCore in shared/jobs.lua,
-- deshalb liest VantPad sie über die FiveM-Resource oder aus den Spielerdaten (players.job JSON).
CREATE TABLE IF NOT EXISTS `players` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `citizenid` varchar(50) NOT NULL,
  `cid` int(11) DEFAULT NULL,
  `license` varchar(255) NOT NULL,
  `name` varchar(255) NOT NULL,
  `money` text NOT NULL,
  `charinfo` text DEFAULT NULL,
  `job` text NOT NULL,
  `gang` text DEFAULT NULL,
  `position` text NOT NULL,
  `metadata` text NOT NULL,
  `inventory` longtext DEFAULT NULL,
  `last_updated` timestamp NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`citizenid`),
  KEY `id` (`id`)
);

CREATE TABLE IF NOT EXISTS `player_vehicles` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `license` varchar(50) DEFAULT NULL,
  `citizenid` varchar(50) DEFAULT NULL,
  `vehicle` varchar(50) DEFAULT NULL,
  `hash` varchar(50) DEFAULT NULL,
  `mods` longtext DEFAULT NULL,
  `plate` varchar(15) NOT NULL,
  `garage` varchar(50) DEFAULT NULL,
  `state` int(11) DEFAULT 1,
  PRIMARY KEY (`id`),
  KEY `plate` (`plate`)
);

INSERT IGNORE INTO `players` (citizenid,cid,license,name,money,charinfo,job,position,metadata) VALUES
 ('ABC12345',1,'license:1111','Max','{}',
  '{"firstname":"Max","lastname":"Richter","birthdate":"1992-03-01","gender":0,"phone":"555-2001","nationality":"Deutsch"}',
  '{"name":"police","label":"Law Enforcement","onduty":true,"grade":{"name":"Chief","level":4},"isboss":true}','{}','{"licences":{"driver":true,"weapon":true}}'),
 ('DEF67890',1,'license:2222','Anna','{}',
  '{"firstname":"Anna","lastname":"Vogel","birthdate":"1998-07-21","gender":1,"phone":"555-2002","nationality":"Deutsch"}',
  '{"name":"police","label":"Law Enforcement","onduty":false,"grade":{"name":"Officer","level":1},"isboss":false}','{}','{"licences":{"driver":true}}'),
 ('GHI13579',1,'license:3333','Paul','{}',
  '{"firstname":"Paul","lastname":"Brandt","birthdate":"1985-12-09","gender":0,"phone":"555-2003","nationality":"Österreich"}',
  '{"name":"ambulance","label":"EMS","onduty":true,"grade":{"name":"Paramedic","level":1},"isboss":false}','{}','{}'),
 ('JKL24680',1,'license:4444','Eva','{}',
  '{"firstname":"Eva","lastname":"Kühn","birthdate":"2001-05-05","gender":1,"phone":"555-2004","nationality":"Deutsch"}',
  '{"name":"mechanic","label":"Mechanic","onduty":true,"grade":{"name":"Owner","level":4},"isboss":true}','{}','{}');

INSERT IGNORE INTO `player_vehicles` (license,citizenid,vehicle,hash,mods,plate,garage) VALUES
 ('license:1111','ABC12345','police','2046537925','{}','LSPD 01','pillboxgarage'),
 ('license:2222','DEF67890','sultan','970598228','{}','ANNA 98','pillboxgarage');
