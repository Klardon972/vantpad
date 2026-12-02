-- VantPad-Tablet im Spiel: NUI-Hülle mit der Weboberfläche im iframe

local open = false
local loaded = false

local function setOpen(state)
    open = state
    SetNuiFocus(state, state)
    -- Keine Eingaben ans Spiel durchreichen, solange das Tablet offen ist (sonst lösen Keybinds beim Tippen aus)
    SetNuiFocusKeepInput(false)
    SendNUIMessage({ type = state and 'open' or 'close' })
end

RegisterNetEvent('vantpad:login', function(url, err)
    if err then
        SendNUIMessage({ type = 'error', message = err })
        return
    end
    loaded = true
    SendNUIMessage({ type = 'load', url = url })
end)

local function toggle()
    if open then
        setOpen(false)
        return
    end
    setOpen(true)
    -- Beim ersten Öffnen anmelden; danach bleibt die Sitzung im iframe erhalten
    if not loaded then TriggerServerEvent('vantpad:requestLogin') end
end

RegisterCommand(Config.TabletCommand, toggle, false)
RegisterKeyMapping(Config.TabletCommand, 'VantPad-Tablet öffnen', 'keyboard', Config.TabletKey)

RegisterNUICallback('close', function(_, cb)
    setOpen(false)
    cb({})
end)

RegisterNUICallback('relogin', function(_, cb)
    loaded = false
    TriggerServerEvent('vantpad:requestLogin')
    cb({})
end)

-- Charakterwechsel: neue Anmeldung erzwingen
AddEventHandler('esx:onPlayerLogout', function() loaded = false end)
RegisterNetEvent('QBCore:Client:OnPlayerUnload', function() loaded = false end)

-- Export für andere Resources (z. B. Item "tablet")
exports('toggleTablet', toggle)
exports('isOpen', function() return open end)

-- ------------------------------------------------------------------ Leitstelle

RegisterNetEvent('vantpad:notify', function(title, text)
    if GetResourceState('ox_lib') == 'started' then
        TriggerEvent('ox_lib:notify', { title = title, description = text, type = 'inform', duration = 8000 })
        return
    end
    BeginTextCommandThefeedPost('STRING')
    AddTextComponentSubstringPlayerName(text)
    EndTextCommandThefeedPostMessagetext('CHAR_CALL911', 'CHAR_CALL911', false, 1, 'VantPad', title)
    EndTextCommandThefeedPostTicker(true, true)
end)

RegisterNetEvent('vantpad:waypoint', function(x, y)
    SetNewWaypoint(x + 0.0, y + 0.0)
end)

-- Funkfrequenz der Fraktion aus dem Tablet beitreten (pma-voice, sonst Ereignis für eigene Funk-Scripts)
RegisterNetEvent('vantpad:radio', function(frequency)
    local channel = tonumber(frequency)
    if GetResourceState('pma-voice') == 'started' and channel then
        exports['pma-voice']:setRadioChannel(channel)
        exports['pma-voice']:setVoiceProperty('radioEnabled', true)
    else
        TriggerEvent('vantpad:radioFrequency', frequency)
    end
    BeginTextCommandThefeedPost('STRING')
    AddTextComponentSubstringPlayerName('Funk: ' .. tostring(frequency))
    EndTextCommandThefeedPostTicker(false, true)
end)

if Config.PanicCommand then
    RegisterCommand(Config.PanicCommand, function() TriggerServerEvent('vantpad:panic') end, false)
    if Config.PanicKey then RegisterKeyMapping(Config.PanicCommand, 'VantPad-Panikknopf', 'keyboard', Config.PanicKey) end
end
