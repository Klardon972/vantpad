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

-- Notbetrieb: Anfragen aus der Oberflaeche (https://<resource>/fbapi) an den Server weiterreichen
local fbPending, fbNext = {}, 0
RegisterNUICallback('fbapi', function(data, cb)
    fbNext = fbNext + 1
    local id = fbNext
    fbPending[id] = cb
    local req = { method = data.method, url = data.url, body = data.body, auth = data.auth }
    if data.body and #data.body > 8000 then
        TriggerLatentServerEvent('vantpad:fb:api', 100000, id, req)
    else
        TriggerServerEvent('vantpad:fb:api', id, req)
    end
    SetTimeout(30000, function()
        local p = fbPending[id]
        if p then
            fbPending[id] = nil
            p({ status = 504, text = '{"error":"Keine Antwort vom Spielserver."}' })
        end
    end)
end)

RegisterNetEvent('vantpad:fb:apiRes', function(id, status, text)
    local p = fbPending[id]
    if not p then return end
    fbPending[id] = nil
    p({ status = status, text = text })
end)

-- Betriebsart gewechselt (Notbetrieb an/aus): neu anmelden
RegisterNetEvent('vantpad:reset', function()
    loaded = false
    SendNUIMessage({ type = 'reset' })
    if open then TriggerServerEvent('vantpad:requestLogin') end
end)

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
