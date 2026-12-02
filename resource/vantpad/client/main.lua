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
