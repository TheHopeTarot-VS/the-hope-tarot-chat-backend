-- Lead star marking (0-3), owner's ideal-customer profile, 2026-10-27.
--
-- One star for each match:
--   concern : love (incl. marriage / relationship / ex / reconciliation),
--             career (job, government job), pregnancy (fertility, conception),
--             divorce (separation)
--   age     : 25 to 48 (from dob, YYYY-MM-DD)
--   city    : a big Indian city (from place_of_birth; unknown city = no star)
--
-- Separate from leads.star_rating (AiSensy routing tags), which is unchanged.
-- Computed in the database by a trigger, so every new or edited lead is scored
-- with no application change. The trigger never blocks a write: any error
-- leaves the row unscored.
-- Note: age is evaluated when the row is written; it is not refreshed daily.

alter table public.leads add column if not exists lead_stars smallint;
alter table public.leads add column if not exists lead_star_factors jsonb;
create index if not exists leads_lead_stars_idx on public.leads (lead_stars);

create or replace function public.tht_lead_star_factors(p_concern text, p_question text, p_dob text, p_pob text)
returns jsonb
language plpgsql
stable
as $$
declare
  c text := lower(coalesce(nullif(trim(p_concern), ''), p_question, ''));
  city text := lower(coalesce(p_pob, ''));
  grp text;
  age int;
  city_ok boolean;
begin
  grp := case
    when c ~ '(divorc|separat|talaq|khula)' then 'divorce'
    when c ~ '(pregnan|fertil|concei|concep|childbirth|ivf|garbh|santan|santaan)' then 'pregnancy'
    when c ~ '(career|\mjob|employ|naukri|nokri|govern|sarkari|promotion|interview|salary|placement|internship)' then 'career'
    when c ~ '(love|relation|partner|\mex\M|reconcil|romant|boyfriend|girlfriend|break ?up|marri|husband|wife|shaadi|shadi|vivah|pyaa?r|rishta|soulmate|crush)' then 'love'
  end;

  if p_dob ~ '^\d{4}-\d{2}-\d{2}$' then
    begin
      if p_dob::date between date '1920-01-01' and current_date then
        age := extract(year from age(current_date, p_dob::date))::int;
      end if;
    exception when others then
      age := null;
    end;
  end if;

  city_ok := city ~ '\m(new delhi|delhi|dehli|gurgaon|gurugram|noida|ghaziabad|faridabad|mumbai|bombay|navi mumbai|thane|pune|bangalore|bengaluru|banglore|hyderabad|secunderabad|chennai|madras|kolkata|calcutta|howrah|ahmedabad|ahemdabad|surat|jaipur|lucknow|chandigarh|mohali|panchkula|indore|bhopal|nagpur|vadodara|baroda|ludhiana|kochi|cochin|coimbatore|visakhapatnam|vizag|patna|kanpur)\M';

  return jsonb_build_object(
    'stars', (grp is not null)::int + coalesce(age between 25 and 48, false)::int + coalesce(city_ok, false)::int,
    'concern_group', grp,
    'concern_match', grp is not null,
    'age', age,
    'age_match', coalesce(age between 25 and 48, false),
    'city_known', nullif(trim(city), '') is not null,
    'city_match', coalesce(city_ok, false)
  );
end;
$$;

create or replace function public.tht_leads_set_stars()
returns trigger
language plpgsql
as $$
declare
  f jsonb;
begin
  begin
    f := public.tht_lead_star_factors(new.star_matches->>'selected_concern', new.question, new.dob, new.place_of_birth);
    new.lead_stars := (f->>'stars')::smallint;
    new.lead_star_factors := f;
  exception when others then
    -- Never block a lead write because of scoring.
    null;
  end;
  return new;
end;
$$;

drop trigger if exists leads_set_stars on public.leads;
create trigger leads_set_stars
  before insert or update of dob, place_of_birth, star_matches, question
  on public.leads
  for each row execute function public.tht_leads_set_stars();
