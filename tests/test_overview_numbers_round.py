"""Overview numbers round (Decision 013, Ibrahim 2026-12-29).

* Forecast finish = the LATEST current finish of ANY activity (actual finish if completed,
  else its remaining early finish, else its planned finish) - whatever its type.
* Baseline finish = the LATEST finish of ANY activity in the baseline (P6's BL Project Finish,
  falling back to the baseline's planned finish).
* Delay (Calendar days) = Baseline finish - Forecast finish, in calendar days; the sign is what
  the subtraction gives (late = negative).
* SPI is shown as a percentage everywhere: EV / PV x 100 to 2 decimals.
* Money carries no currency label.
"""
from datetime import datetime

from p6_evm.parser import ScheduleData
from p6_evm.schedule_view import project_finish_dates
from p6_evm.overview_excel import overview_excel
from utils import spi_text, money_text


def _act(oid, aid, typ='TT_Task', planned=None, early=None, actual=None):
    return {'object_id': oid, 'id': aid, 'task_type': typ, 'planned_finish': planned,
            'remaining_early_finish': early, 'actual_finish': actual}


def _data(acts, baseline):
    d = ScheduleData()
    d.activities = {a['object_id']: a for a in acts}
    for aid, fin in baseline.items():
        d.baseline_by_id[aid] = {'planned_start': None, 'planned_finish': fin}
        d.baseline_dates_by_id[aid] = {'start': None, 'finish': fin}
    d.baseline_source = 'embedded'
    return d


def test_latest_dates_of_any_activity_type_snt_case():
    # SNT 22-Aug-2025: a TASK (Aluminum Windows) and the Project Completion milestone share the
    # latest forecast finish; the windows task's own baseline finish (18-Aug) must NOT be shown -
    # the baseline's latest finish (30-Aug, Project Completion) is.
    d = _data([
        _act('1', 'EX-5130-GC-ARC-BAT', planned=datetime(2025, 12, 31, 8, 14), early=datetime(2025, 12, 31, 8, 14)),
        _act('2', 'KM-1130-GC', 'TT_FinMile', planned=datetime(2025, 12, 31, 8, 14), early=datetime(2025, 12, 31, 8, 14)),
        _act('3', 'A-100', planned=datetime(2025, 6, 1), actual=datetime(2025, 6, 3)),
    ], {'EX-5130-GC-ARC-BAT': datetime(2025, 8, 18, 9, 30), 'KM-1130-GC': datetime(2025, 8, 30, 7, 3),
        'A-100': datetime(2025, 6, 1)})
    f = project_finish_dates(d)
    assert f['forecast_finish'] == datetime(2025, 12, 31, 8, 14)
    assert f['baseline_finish'] == datetime(2025, 8, 30, 7, 3)
    assert f['delay_calendar_days'] == -123          # 30-Aug-2025 - 31-Dec-2025


def test_forecast_uses_actual_then_remaining_early_then_planned():
    d = _data([
        # completed: its ACTUAL finish counts even if planned was earlier
        _act('1', 'DONE', planned=datetime(2026, 1, 10), actual=datetime(2026, 3, 1)),
        # in progress: remaining early finish (the forecast), not the frozen planned finish
        _act('2', 'OPEN', planned=datetime(2026, 2, 1), early=datetime(2026, 2, 20)),
    ], {'DONE': datetime(2026, 1, 10), 'OPEN': datetime(2026, 2, 1)})
    f = project_finish_dates(d)
    assert f['forecast_finish'] == datetime(2026, 3, 1)
    assert f['baseline_finish'] == datetime(2026, 2, 1)
    assert f['delay_calendar_days'] == -28


def test_ahead_of_baseline_is_positive_and_no_baseline_gives_none():
    d = _data([_act('1', 'M', 'TT_FinMile', planned=datetime(2027, 7, 1), early=datetime(2027, 7, 1))],
              {'M': datetime(2027, 7, 31)})
    assert project_finish_dates(d)['delay_calendar_days'] == 30
    d2 = _data([_act('1', 'M', planned=datetime(2027, 7, 1))], {})
    f2 = project_finish_dates(d2)
    assert f2['forecast_finish'] == datetime(2027, 7, 1)
    assert f2['baseline_finish'] is None and f2['delay_calendar_days'] is None


def test_empty_schedule_never_raises():
    f = project_finish_dates(ScheduleData())
    assert f == {'forecast_finish': None, 'baseline_finish': None, 'delay_calendar_days': None}


def test_spi_text_is_a_percentage_to_two_decimals():
    assert spi_text(0.641589876872207) == '64.16%'
    assert spi_text(1) == '100.00%'
    assert spi_text(None) == '—'
    assert spi_text('x') == '—'


def test_money_text_full_value_no_currency_label():
    assert money_text(652633400.0539386) == '652,633,400.05'
    assert money_text(0) == '0.00'
    assert money_text(None) == '—'
    assert 'EGP' not in money_text(1.5e9) and '$' not in money_text(1.5e9)


def _ov_result():
    return {
        'project_name': 'GBT', 'data_date': '2026-08-09T08:00:00', 'activity_count': 1503,
        'calendar_count': 4, 'spi': 0.64, 'delay_days': 72,
        'expected_finish': '2027-05-22T16:00:00', 'baseline_finish': '2027-02-09T16:00:00',
        'delay_calendar_days': -102,
        'cost_loaded': {'activities': 794, 'all_activities': 1503, 'bac': 916262587.95,
                        'planned_pct': 0.7122776905174655, 'actual_pct': 0.4569901557579206,
                        'pv': 652633400.0539386, 'ev': 418722982.7832963, 'spi': 0.641589876872207},
        'progress_groups': [{'key': 'code:AGI Phase', 'label': 'AGI Phase', 'rows': [
            {'name': 'Phase C', 'activities': 410, 'bac': 4.7e8, 'planned_pct': 0.6382, 'actual_pct': 0.2547},
            {'name': '(No code assigned)', 'activities': 2, 'bac': 5.2e6, 'planned_pct': 0.0, 'actual_pct': 0.0}]}],
        'categories': {},
    }


def _rows(sheets, title):
    blk = next(b for b in sheets[0]['blocks'] if b['title'].startswith(title))
    return {r[0]: r for r in blk['rows']}


def test_overview_excel_follows_the_new_rules():
    sheets = overview_excel({'result': _ov_result()})
    kpi = _rows(sheets, 'Key Indicators')
    assert kpi['SPI · schedule %'][1] == 64.16               # numeric in Excel, shown as a %
    assert kpi['Delay (Calendar days)'][1] == -102
    assert 'Delay' not in kpi                                   # the old working-day row is gone
    assert kpi['Planned value'][1] == 652633400.05            # full value, no currency label
    assert kpi['Earned value'][1] == 418722982.78
    flat = repr(sheets)
    assert 'EGP' not in flat
    summary = _rows(sheets, 'Project Summary')
    assert 'Calendars' not in summary                          # the calendars chip is removed


def test_overview_excel_delay_falls_back_to_the_two_dates():
    r = _ov_result(); r.pop('delay_calendar_days')
    kpi = _rows(overview_excel({'result': r}), 'Key Indicators')
    assert kpi['Delay (Calendar days)'][1] == -102              # 09-Feb-2027 - 22-May-2027


def test_overview_excel_can_hide_no_code_assigned():
    r = _ov_result()
    shown = _rows(overview_excel({'result': r, 'progress_group': 'code:AGI Phase'}), 'Progress by')
    assert '(No code assigned)' in shown
    hidden = _rows(overview_excel({'result': r, 'progress_group': 'code:AGI Phase', 'hide_no_code': True}), 'Progress by')
    assert '(No code assigned)' not in hidden and 'Phase C' in hidden


def test_end_to_end_from_a_p6_xml_file(tmp_path):
    """Real reader path: a P6 XML (the repo fixture) with ACT002's forecast moved 20 days late and
    the expected values read straight from the XML text - not from the code under test."""
    import re
    from p6_evm.parser import parse_file
    src = open('tests/fixtures/minimal.xml', encoding='utf-8').read()
    # the UPDATE project's ACT002 now forecasts 20-Jan-2025; its baseline copy stays 31-Dec-2024
    head, tail = src.split('<BaselineProject>', 1)
    head = head.replace('<PlannedFinishDate>2024-12-31T00:00:00</PlannedFinishDate>',
                        '<PlannedFinishDate>2025-01-20T00:00:00</PlannedFinishDate>')
    p = tmp_path / 'late.xml'
    p.write_text(head + '<BaselineProject>' + tail, encoding='utf-8')
    latest_bl = max(re.findall(r'<PlannedFinishDate>([^<]+)</PlannedFinishDate>', tail))
    f = project_finish_dates(parse_file(str(p)))
    assert f['forecast_finish'] == datetime(2025, 1, 20)
    assert f['baseline_finish'].isoformat() == latest_bl == '2024-12-31T00:00:00'
    assert f['delay_calendar_days'] == -20          # 31-Dec-2024 - 20-Jan-2025, late = negative
