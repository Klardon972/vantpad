fx_version 'cerulean'
game 'gta5'
lua54 'yes'

name 'vantpad'
author 'VantPad'
description 'VantPad – Verbindung zwischen Spielserver und VantPad (Tablet, Spielerdaten, Dienststatus, Livemap)'
version '0.1.0'

shared_script 'config.lua'

-- Notbetrieb (server/fallback.js) braucht Node 22
node_version '22'

server_scripts {
    'server/util.lua',
    'server/adapters/esx.lua',
    'server/adapters/qbcore.lua',
    'server/adapters/standalone.lua',
    'server/main.lua',
    'server/integrations.lua',
    'server/fallback.js',
}

client_scripts {
    'client/main.lua',
}

ui_page 'ui/index.html'

files {
    'ui/index.html',
    -- Oberflaeche fuer den Notbetrieb
    'web/index.html',
    'web/favicon.png',
    'web/assets/*',
    'web/brand/*',
    'web/map/*',
}
