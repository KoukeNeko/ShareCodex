package query

import (
	"context"
	"sort"
	"time"

	"github.com/KoukeNeko/ShareCodex/internal/attribution"
	"github.com/KoukeNeko/ShareCodex/internal/server/storage"
	"github.com/KoukeNeko/ShareCodex/internal/syncapi"
)

// ReportPeriods are the spans the popup's usage view offers.
var ReportPeriods = []Period{{"24h", 24, 0}, {"7d", 0, 7}, {"30d", 0, 30}, {"90d", 0, 90}}

// ReportPeriodByID is the report period named id, 7 days when id names
// none.
func ReportPeriodByID(id string) Period {
	for _, p := range ReportPeriods {
		if p.ID == id {
			return p
		}
	}
	return ReportPeriods[1]
}

// Report is one member's usage over a period for the popup's usage view,
// binned by hour over a day and by day otherwise in loc. viewerID is the
// person asking; a member who does not exist is storage.ErrNotFound.
func Report(ctx context.Context, st *storage.Store, viewerID, personID string, period Period, f storage.ReportFilter, loc *time.Location, now time.Time) (syncapi.UsageReport, error) {
	p, err := st.Person(ctx, personID)
	if err != nil {
		return syncapi.UsageReport{}, err
	}
	start, unit, bin := reportStart(period, now.In(loc))
	rows, err := st.PersonReport(ctx, personID, start, now, unit, loc.String(), f)
	if err != nil {
		return syncapi.UsageReport{}, err
	}
	sessions, err := st.PersonSessions(ctx, personID, start, now, f)
	if err != nil {
		return syncapi.UsageReport{}, err
	}
	devices, err := st.PersonDevices(ctx, personID)
	if err != nil {
		return syncapi.UsageReport{}, err
	}

	out := syncapi.UsageReport{
		PersonID: p.ID, Name: p.DisplayName, IsYou: p.ID == viewerID, Period: period.ID,
		Start: start.UTC(), End: now.UTC(), BinMinutes: int(bin / time.Minute),
		Speeds: []syncapi.SpeedUsage{}, Products: []syncapi.ProductUsage{}, Models: []syncapi.ReportModel{},
		Series: []syncapi.UsagePoint{}, Devices: []syncapi.DeviceOption{},
	}
	var parts attribution.Parts
	speeds := map[string]*syncapi.SpeedUsage{}
	products := map[string]*syncapi.ProductUsage{}
	models := map[string]*syncapi.ReportModel{}
	points := map[string]*syncapi.UsagePoint{}
	for _, r := range rows {
		tokens := r.Tokens.Input + r.Tokens.CachedInput + r.Tokens.CacheWrite + r.Tokens.Output
		key := r.Product + "\x00" + modelKey(r.Model, r.Gateway) + "\x00" + boolKey(r.ThirdParty)
		m := models[key]
		if m == nil {
			m = &syncapi.ReportModel{Model: r.Model, Gateway: r.Gateway, Product: r.Product, ThirdParty: r.ThirdParty}
			models[key] = m
		}
		if r.ThirdParty {
			// Like MemberUsage: shown by its tokens, outside the totals.
			addRow(&m.Totals, r, 0)
			continue
		}
		cost := attribution.SpeedCostParts(r.Model, r.Speed, r.Tokens)
		parts = parts.Add(cost)
		usd := cost.Total()
		addRow(&out.Total, r, usd)
		addRow(&m.Totals, r, usd)

		pu := products[r.Product]
		if pu == nil {
			pu = &syncapi.ProductUsage{Product: r.Product}
			products[r.Product] = pu
		}
		addRow(&pu.Totals, r, usd)

		speed := r.Speed
		if speed != attribution.SpeedFast {
			speed = "standard"
		}
		su := speeds[speed]
		if su == nil {
			su = &syncapi.SpeedUsage{Speed: speed}
			speeds[speed] = su
		}
		su.Tokens += tokens
		su.CostUSD += usd

		pk := r.Bin.UTC().Format(time.RFC3339) + "\x00" + r.Product
		pt := points[pk]
		if pt == nil {
			pt = &syncapi.UsagePoint{Start: r.Bin.UTC(), Product: r.Product}
			points[pk] = pt
		}
		pt.Tokens += tokens
		pt.CostUSD += usd
	}
	out.Cost = syncapi.CostParts{Input: parts.Input, CachedInput: parts.CachedInput, CacheWrite: parts.CacheWrite, Output: parts.Output, CacheSavings: parts.CacheSavings}

	for product, n := range sessions {
		out.Sessions += n
		if pu := products[product]; pu != nil {
			pu.Sessions = n
		}
	}
	for _, s := range []string{"standard", attribution.SpeedFast} {
		if su := speeds[s]; su != nil {
			out.Speeds = append(out.Speeds, *su)
		}
	}
	for _, pu := range products {
		out.Products = append(out.Products, *pu)
	}
	sort.Slice(out.Products, func(i, j int) bool {
		if ti, tj := Tokens(out.Products[i].Totals), Tokens(out.Products[j].Totals); ti != tj {
			return ti > tj
		}
		return out.Products[i].Product < out.Products[j].Product
	})
	for _, m := range models {
		out.Models = append(out.Models, *m)
	}
	sort.Slice(out.Models, func(i, j int) bool {
		a, b := out.Models[i], out.Models[j]
		if ta, tb := Tokens(a.Totals), Tokens(b.Totals); ta != tb {
			return ta > tb
		}
		if a.Model != b.Model {
			return a.Model < b.Model
		}
		return a.Gateway < b.Gateway
	})
	for _, pt := range points {
		out.Series = append(out.Series, *pt)
	}
	sort.Slice(out.Series, func(i, j int) bool {
		if !out.Series[i].Start.Equal(out.Series[j].Start) {
			return out.Series[i].Start.Before(out.Series[j].Start)
		}
		return out.Series[i].Product < out.Series[j].Product
	})
	for _, d := range devices {
		out.Devices = append(out.Devices, syncapi.DeviceOption{ID: d.ID, Name: d.Name})
	}
	return out, nil
}

// reportStart is where a report over period ending at now starts, with the
// unit and length of its bins: the last 24 whole hours for a day, else the
// last whole days, today included.
func reportStart(period Period, now time.Time) (time.Time, string, time.Duration) {
	if period.Days == 0 {
		// Truncate counts from UTC, which a zone offset by half an hour
		// would split mid-hour.
		hour := time.Date(now.Year(), now.Month(), now.Day(), now.Hour(), 0, 0, 0, now.Location())
		return hour.Add(-time.Duration(period.Hours-1) * time.Hour), "hour", time.Hour
	}
	y, m, d := now.Date()
	return time.Date(y, m, d-period.Days+1, 0, 0, 0, 0, now.Location()), "day", 24 * time.Hour
}

func addRow(u *syncapi.UsageTotals, r storage.ReportRow, cost float64) {
	u.Input += r.Tokens.Input
	u.CachedInput += r.Tokens.CachedInput
	u.CacheWrite += r.Tokens.CacheWrite
	u.Output += r.Tokens.Output
	u.Requests += r.Requests
	u.CostUSD += cost
}

func boolKey(b bool) string {
	if b {
		return "1"
	}
	return "0"
}
