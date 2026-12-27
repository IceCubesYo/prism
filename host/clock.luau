local function clockInfo(): { now: number, offset: number }
    local now = os.time()
    local here = os.date("*t", now)
    local utc = os.date("!*t", now)
    local days = if here.year ~= utc.year then math.sign(here.year - utc.year) else here.yday - utc.yday
    return { now = now, offset = days * 86400 + (here.hour - utc.hour) * 3600 + (here.min - utc.min) * 60 }
end

return clockInfo
