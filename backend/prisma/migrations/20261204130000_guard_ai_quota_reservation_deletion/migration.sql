CREATE FUNCTION guard_ai_quota_reservation_deletion()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD."reservationStatus" = 'RESERVED' THEN
    RAISE EXCEPTION 'AI quota reservation must be finalized before job deletion'
      USING ERRCODE = '23514';
  END IF;

  RETURN OLD;
END;
$$;

CREATE TRIGGER "AiPlanningJob_guard_reserved_deletion"
BEFORE DELETE ON "AiPlanningJob"
FOR EACH ROW
EXECUTE FUNCTION guard_ai_quota_reservation_deletion();
