fx_version 'cerulean'
game 'gta5'
lua54 'yes'

name 'vantpad'
author 'VantPad'
description 'VantPad – Verbindung zwischen Spielserver und VantPad (Tablet, Spielerdaten, Dienststatus, Livemap)'
version '0.1.0'

shared_script 'config.lua'

server_scripts {
    'server/util.lua',
    'server/adapters/esx.lua',
    'server/adapters/qbcore.lua',
    'server/adapters/standalone.lua',
    'server/main.lua',
}

client_scripts {
    'client/main.lua',
}

ui_page 'ui/index.html'

files {
    'ui/index.html',
}
