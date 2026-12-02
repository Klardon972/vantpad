-- Standalone-Adapter: kein Framework. Jobs kommen aus Config.StandaloneJobs,
-- die Zuordnung Spieler -> Job setzen andere Resources über den Export setPlayerJob.
local A = { id = 'standalone' }
local state = {} -- [src] = { job, grade, onDuty }

function A.detect() return true end
function A.init() end

function A.jobs()
    local out = {}
    for name, j in pairs(Config.StandaloneJobs or {}) do
        out[#out + 1] = { name = name, label = j.label or name, grades = j.grades or {} }
    end
    return out
end

function A.player(src)
    local license = VP.license(src)
    if not license then return nil end
    local s = state[src] or { job = 'unemployed', grade = 0, onDuty = false }
    return {
        identifier = license,
        name = GetPlayerName(src),
        job = s.job,
        grade = s.grade,
        onDuty = s.onDuty,
        hasItem = function() return true end,
    }
end

local emitFn
function A.listen(emit) emitFn = emit end

local function setPlayerJob(src, job, grade, onDuty)
    local old = state[src]
    state[src] = { job = job, grade = tonumber(grade) or 0, onDuty = onDuty ~= false }
    if emitFn then
        emitFn('job', { identifier = VP.license(src), job = job, grade = tonumber(grade) or 0, oldJob = old and old.job, oldGrade = old and old.grade })
    end
    -- andere Resources (eigenes Jobsystem) informieren
    TriggerEvent('vantpad:jobChanged', src, job, tonumber(grade) or 0)
end
exports('setPlayerJob', setPlayerJob)

function A.setJob(src, job, grade)
    setPlayerJob(src, job, grade, false)
end

AddEventHandler('playerDropped', function()
    state[source] = nil
end)

VP.Adapters.standalone = A
