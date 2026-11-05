-- Lead star marking: city removed (owner, 2026-10-27). City was known for
-- under 1% of leads, so the scale is now 0-2 stars: concern + age (25-48).
-- Applied after 20261027_lead_stars.sql; all leads were re-scored with the
-- leads_touch trigger paused (updated_at kept).

create or replace function public.tht_lead_star_factors(p_concern text, p_question text, p_dob text, p_pob text)
returns jsonb
language plpgsql
stable
as $$
declare
  c text := lower(coalesce(nullif(trim(p_concern), ''), p_question, ''));
  grp text;
  age int;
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

  -- 0-2 stars: concern + age. City was dropped on 2026-10-27 (known for <1% of leads).
  return jsonb_build_object(
    'stars', (grp is not null)::int + coalesce(age between 25 and 48, false)::int,
    'concern_group', grp,
    'concern_match', grp is not null,
    'age', age,
    'age_match', coalesce(age between 25 and 48, false)
  );
end;
$$;

drop trigger if exists leads_set_stars on public.leads;
create trigger leads_set_stars
  before insert or update of dob, star_matches, question
  on public.leads
  for each row execute function public.tht_leads_set_stars();

-- Re-score every lead without touching updated_at.
begin;
alter table public.leads disable trigger leads_touch;
with f as (
  select id, public.tht_lead_star_factors(star_matches->>'selected_concern', question, dob, place_of_birth) j from public.leads
)
update public.leads l set lead_stars = (f.j->>'stars')::smallint, lead_star_factors = f.j from f where f.id = l.id;
alter table public.leads enable trigger leads_touch;
commit;
