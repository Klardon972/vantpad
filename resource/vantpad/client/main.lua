-- VantPad-Tablet im Spiel: NUI-Hülle mit der Weboberfläche im iframe

local open = false
local loaded = false

-- ------------------------------------------------------------------ Tablet in der Hand
local ANIM_DICT = 'amb@code_human_in_bus_passenger_idles@female@tablet@base'
local ANIM_NAME = 'base'
local PROP_MODEL = 'prop_cs_tablet'
local prop = nil
local propToken = 0 -- schützt vor verspätetem Laden nach schnellem Schließen

local function loadWithTimeout(request, isLoaded, ms)
    request()
    local deadline = GetGameTimer() + ms
    while not isLoaded() do
        if GetGameTimer() > deadline then return false end
        Wait(10)
    end
    return true
end

local animStarted = false

local function removeProp()
    propToken = propToken + 1 -- beendet auch die Überwachungsschleife in holdTablet
    local ped = PlayerPedId()
    if prop and DoesEntityExist(prop) then
        DetachEntity(prop, true, false)
        DeleteEntity(prop)
    end
    prop = nil
    -- Animation immer beenden (die Prüfung mit IsEntityPlayingAnim war unzuverlässig, die Animation lief weiter)
    if animStarted then
        animStarted = false
        StopAnimTask(ped, ANIM_DICT, ANIM_NAME, 2.0)
        ClearPedSecondaryTask(ped)
        RemoveAnimDict(ANIM_DICT)
    end
end

local function holdTablet()
    if not Config.TabletProp then return end
    removeProp()
    local token = propToken
    CreateThread(function()
        local ped = PlayerPedId()
        if IsEntityDead(ped) or IsPedInAnyVehicle(ped, false) and GetPedInVehicleSeat(GetVehiclePedIsIn(ped, false), -1) == ped then
            return -- tot oder am Steuer: kein Tablet in der Hand
        end
        local model = GetHashKey(PROP_MODEL)
        local okDict = loadWithTimeout(function() RequestAnimDict(ANIM_DICT) end, function() return HasAnimDictLoaded(ANIM_DICT) end, 2000)
        local okModel = loadWithTimeout(function() RequestModel(model) end, function() return HasModelLoaded(model) end, 2000)
        if token ~= propToken or not open then
            if okModel then SetModelAsNoLongerNeeded(model) end
            return
        end
        if okModel then
            local c = GetEntityCoords(ped)
            prop = CreateObject(model, c.x, c.y, c.z + 0.2, true, true, false)
            SetEntityCollision(prop, false, false)
            AttachEntityToEntity(prop, ped, GetPedBoneIndex(ped, 60309), 0.03, 0.002, -0.0, 10.0, 160.0, 0.0, true, false, false, false, 2, true)
            SetModelAsNoLongerNeeded(model)
        end
        if okDict then
            TaskPlayAnim(ped, ANIM_DICT, ANIM_NAME, 3.0, 3.0, -1, 49, 0, false, false, false)
            animStarted = true
        end
        -- Tablet weg, wenn der Spieler stirbt; Animation neu starten, falls sie abgebrochen wurde (z. B. Ragdoll)
        while token == propToken and open do
            Wait(500)
            if token ~= propToken or not open then break end
            ped = PlayerPedId()
            if IsEntityDead(ped) then
                removeProp()
                break
            end
            if okDict and not IsEntityPlayingAnim(ped, ANIM_DICT, ANIM_NAME, 3) and not IsPedRagdoll(ped) then
                TaskPlayAnim(ped, ANIM_DICT, ANIM_NAME, 3.0, 3.0, -1, 49, 0, false, false, false)
                animStarted = true
            end
        end
    end)
end

AddEventHandler('onResourceStop', function(name)
    if name == GetCurrentResourceName() then removeProp() end
end)

local function setOpen(state)
    open = state
    SetNuiFocus(state, state)
    -- Keine Eingaben ans Spiel durchreichen, solange das Tablet offen ist (sonst lösen Keybinds beim Tippen aus)
    SetNuiFocusKeepInput(false)
    SendNUIMessage({ type = state and 'open' or 'close' })
    if state then holdTablet() else removeProp() end
end

local preloading = false

RegisterNetEvent('vantpad:login', function(url, err)
    if err then
        -- Fehler beim stillen Vorladen nicht anzeigen; beim Öffnen wird erneut angefragt
        if preloading and not open then
            preloading = false
            return
        end
        preloading = false
        SendNUIMessage({ type = 'error', message = err })
        return
    end
    preloading = false
    loaded = true
    SendNUIMessage({ type = 'load', url = url })
end)

local lastToggle = -10000
local function toggle()
    lastToggle = GetGameTimer()
    if open then
        setOpen(false)
        return
    end
    setOpen(true)
    -- Beim ersten Öffnen anmelden; danach bleibt die Sitzung im iframe erhalten
    if not loaded then TriggerServerEvent('vantpad:requestLogin') end
end

RegisterCommand(Config.TabletCommand, toggle, false)

-- Oberfläche nach dem Spawn still im Hintergrund laden, damit das erste Öffnen nicht die ganze Seite lädt
local function preload()
    if Config.Preload == false or loaded or open or preloading then return end
    preloading = true
    TriggerServerEvent('vantpad:requestLogin')
end
CreateThread(function()
    while not NetworkIsPlayerActive(PlayerId()) do Wait(1000) end
    Wait(tonumber(Config.PreloadDelay) or 20000)
    preload()
end)
AddEventHandler('esx:playerLoaded', function() SetTimeout(8000, preload) end)
RegisterNetEvent('QBCore:Client:OnPlayerLoaded', function() SetTimeout(8000, preload) end)
RegisterKeyMapping(Config.TabletCommand, 'VantPad-Tablet öffnen', 'keyboard', Config.TabletKey)

-- ------------------------------------------------------------------ Konto (/vantpad)
local accountOpen = false
-- Früher hieß der Tablet-Befehl selbst "vantpad". FiveM merkt sich Tastenbelegungen beim Spieler je Befehlsname,
-- deshalb löst F5 bei vielen Spielern weiterhin "vantpad" aus. Kommt der Befehl von der Tablet-Taste (Taste gerade
-- gedrückt oder das Tablet wurde im selben Moment umgeschaltet), wird er wie die Taste behandelt, nicht als Konto-Abfrage.
local FKEYS = { F1 = 0x70, F2 = 0x71, F3 = 0x72, F4 = 0x73, F5 = 0x74, F6 = 0x75, F7 = 0x76, F8 = 0x77, F9 = 0x78, F10 = 0x79, F11 = 0x7A, F12 = 0x7B }
local function tabletKeyDown()
    local vk = FKEYS[tostring(Config.TabletKey or ''):upper()]
    if not vk or not IsRawKeyDown then return false end
    local ok, down = pcall(IsRawKeyDown, vk)
    return ok and down == true
end

if Config.AccountCommand then
    RegisterCommand(Config.AccountCommand, function()
        local viaKey = tabletKeyDown()
        CreateThread(function()
            Wait(150) -- falls beide Belegungen auf derselben Taste liegen, läuft "tablet" ggf. erst danach
            if GetGameTimer() - lastToggle < 400 then return end -- Taste hat das Tablet schon umgeschaltet
            if viaKey then return toggle() end
            TriggerServerEvent('vantpad:account', 'info')
        end)
    end, false)
end

RegisterNetEvent('vantpad:account', function(data)
    accountOpen = true
    SetNuiFocus(true, true)
    SetNuiFocusKeepInput(false)
    SendNUIMessage({ type = 'account', data = data })
end)

RegisterNUICallback('accountReset', function(_, cb)
    TriggerServerEvent('vantpad:account', 'reset')
    cb({})
end)

RegisterNUICallback('accountClose', function(_, cb)
    accountOpen = false
    -- Fokus nur freigeben, wenn das Tablet nicht offen ist
    if not open then SetNuiFocus(false, false) end
    cb({})
end)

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

-- Telefonnummer im Tablet angeklickt: Tablet schließen, Handy öffnen und anrufen (lb-phone, Client-Export CreateCall)
RegisterNUICallback('call', function(data, cb)
    cb({})
    local number = type(data) == 'table' and tostring(data.number or ''):gsub('[^%d%+%-%s]', ''):sub(1, 20) or ''
    if number == '' then return end
    local res = Config.Phone
    if not res or GetResourceState(res) ~= 'started' then
        BeginTextCommandThefeedPost('STRING')
        AddTextComponentSubstringPlayerName(('Kein Handy-Script gefunden. Nummer: %s'):format(number))
        EndTextCommandThefeedPostTicker(false, true)
        return
    end
    setOpen(false)
    CreateThread(function()
        Wait(250) -- Tablet-Fokus freigeben, bevor das Handy ihn übernimmt
        local ok, err = pcall(function()
            exports[res]:ToggleOpen(true)
            Wait(300)
            exports[res]:CreateCall({ number = number })
        end)
        if not ok then
            BeginTextCommandThefeedPost('STRING')
            AddTextComponentSubstringPlayerName('Anruf nicht möglich (Handy fehlt oder gesperrt).')
            EndTextCommandThefeedPostTicker(false, true)
            if Config.Debug then print('[VantPad] Anruf fehlgeschlagen: ' .. tostring(err)) end
        end
    end)
end)

RegisterNUICallback('relogin', function(_, cb)
    loaded = false
    preloading = not open -- Auffrischen im Hintergrund: Fehler erst beim Öffnen zeigen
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

-- ------------------------------------------------------------------ Fahrzeugmodelle (Add-ons)
-- Server fragt nach Hashes, die VantPad nicht kennt; Name/Bezeichnung kommen aus den Spieldaten.
RegisterNetEvent('vantpad:resolveModels', function(hashes)
    if type(hashes) ~= 'table' then return end
    local out = {}
    for _, h in ipairs(hashes) do
        local hash = tonumber(h)
        if hash and IsModelInCdimage(hash) and IsModelAVehicle(hash) then
            local name = GetDisplayNameFromVehicleModel(hash)
            if name and name ~= '' and name ~= 'CARNOTFOUND' then
                local label = GetLabelText(name)
                local make = GetMakeNameFromVehicleModel and GetMakeNameFromVehicleModel(hash) or nil
                local makeLabel = (make and make ~= '') and GetLabelText(make) or nil
                out[#out + 1] = {
                    hash = hash,
                    name = name,
                    label = (label ~= 'NULL') and label or nil,
                    manufacturer = (makeLabel and makeLabel ~= 'NULL') and makeLabel or nil,
                    classId = GetVehicleClassFromName(hash),
                }
            end
        end
    end
    if #out > 0 then TriggerServerEvent('vantpad:modelsResolved', out) end
end)

-- ------------------------------------------------------------------ Radar / Fahndung nach Kennzeichen
-- Der Server schickt Spielern in Config.RadarJobs die Fahndungsliste. Andere Scripts fragen sie hier ab:
--   local hit = exports.vantpad:wantedPlate(GetVehicleNumberPlateText(veh))
--   if hit then -- hit.reason, hit.kind ('vehicle' | 'person'), hit.name
local wantedPlates = {}
local function normPlate(p)
    return (tostring(p or ''):gsub('%s+', '')):upper()
end
RegisterNetEvent('vantpad:wantedPlates', function(list)
    if type(list) == 'table' then wantedPlates = list end
end)
local function wantedPlate(plate)
    local key = normPlate(plate)
    if key == '' then return nil end
    return wantedPlates[key]
end
exports('wantedPlate', wantedPlate)
-- Prüfen im Spiel: /fahndungscheck            → wie viele Kennzeichen die Fahndungsliste hat
--                 /fahndungscheck LS 4021    → ob dieses Kennzeichen gesucht wird
RegisterCommand('fahndungscheck', function(_, args)
    local n = 0
    for _ in pairs(wantedPlates) do n = n + 1 end
    local plate = table.concat(args, ' ')
    local msg = ('Fahndungsliste: %d Kennzeichen'):format(n)
    if n == 0 then msg = msg .. ' (leer – Job nicht in Config.RadarJobs, keine Fahndung eingetragen oder Liste noch nicht geladen, bis 30 s)' end
    if plate ~= '' then
        local hit = wantedPlate(plate)
        msg = msg .. (' · %s: %s'):format(plate, hit and ('GESUCHT – ' .. tostring(hit.reason or '')) or 'nicht gesucht')
    end
    BeginTextCommandThefeedPost('STRING')
    AddTextComponentSubstringPlayerName(msg)
    EndTextCommandThefeedPostTicker(false, true)
    print('[VantPad] ' .. msg)
end, false)
-- Alternative ohne Export: TriggerEvent('vantpad:radarCheck', kennzeichen) → bei Treffer TriggerEvent('vantpad:radarHit', kennzeichen, info)
local lastHit = {}
AddEventHandler('vantpad:radarCheck', function(plate)
    local hit = wantedPlate(plate)
    if not hit then return end
    local key = normPlate(plate)
    TriggerEvent('vantpad:radarHit', plate, hit)
    -- Hinweis höchstens einmal pro Minute und Kennzeichen
    if not lastHit[key] or GetGameTimer() - lastHit[key] > 60000 then
        lastHit[key] = GetGameTimer()
        local who = hit.kind == 'person' and ('Halter gesucht' .. (hit.name and (': ' .. hit.name) or '')) or 'Fahrzeug gesucht'
        BeginTextCommandThefeedPost('STRING')
        AddTextComponentSubstringPlayerName(('~r~FAHNDUNG~w~ %s~n~%s~n~%s'):format(tostring(plate), who, tostring(hit.reason or '')))
        EndTextCommandThefeedPostTicker(true, true)
        PlaySoundFrontend(-1, 'TIMER_STOP', 'HUD_MINI_GAME_SOUNDSET', true)
    end
end)
