--Produce rental details
SELECT * FROM rental 
 INNER JOIN customer on customer.customer_id = rental.customer_id 
  INNER JOIN vehicle on vehicle.vehicle_id = rental.vehicle_id
   INNER JOIN vehicle_category on vehicle_category.category_id = vehicle.category_id
ORDER BY 
rental.pickup_at,
customer.full_name,
customer.phone;

--Show overdue rentals
SELECT rental.*,
    CASE 
        WHEN rental.due_at < :REFERENCE_TIME
    THEN 'Overdue'
    ELSE ''
END 'is_overdue'
FROM rental
WHERE rental.status = 'active'
ORDER BY 
rental.due_at,
rental.rental_id;


-- Calculate charge of rental
WITH rental_totals AS (
    SELECT
        r.rental_id,
        r.status,
        r.pickup_at,
        r.due_at,
        r.returned_at,
        r.agreed_daily_rate_cents,

        CASE
            -- Completed rentals use the actual return time,
            -- but never charge less than the agreed term.
            WHEN r.status = 'completed'
                THEN MAX(r.due_at, r.returned_at)

            -- Reserved rentals remain contracted quotes.
            ELSE r.due_at
        END AS billing_end,

        COALESCE(
            (
                SELECT SUM(p.amount_cents)
                FROM payment AS p
                WHERE p.rental_id = r.rental_id
            ), 0
        ) AS total_payments
    FROM rental AS r
    WHERE r.status NOT IN ('cancelled')
),

rental_days AS (
    SELECT
        rental_totals.*,

        CAST(
            strftime('%s', billing_end) AS INTEGER
        ) - CAST(
            strftime('%s', pickup_at) AS INTEGER
        ) AS elapsed_seconds
    FROM rental_totals
),

billing AS (
    SELECT
        rental_days.*,
        MAX(1, (elapsed_seconds + 86399) / 86400)
            AS billed_days
    FROM rental_days
)

SELECT
    rental_id,
    status,
    pickup_at,
    due_at,
    returned_at,
    billed_days,
    agreed_daily_rate_cents,

    billed_days * agreed_daily_rate_cents
        AS rental_charge_cents,

    total_payments,
    (billed_days * agreed_daily_rate_cents - total_payments)
        AS remaining_balance_cents

FROM billing
ORDER BY
    pickup_at,
    rental_id;


-- Vehicle Availability given time period
SELECT
    vehicle.*
FROM vehicle
-- Find conflicting rentals and reservations
WHERE NOT EXISTS 
(
    SELECT 1 
    FROM rental
    WHERE rental.vehicle_id = vehicle.vehicle_id
    AND rental.status <> 'cancelled'
        AND JULIANDAY(rental.pickup_at) < JULIANDAY(:DROPOFF_DATE)
            AND ((rental.status = 'completed' 
                AND JULIANDAY(rental.returned_at) >= JULIANDAY(:PICKUP_DATE)) 
            OR (rental.status = 'active' 
                AND JULIANDAY(rental.returned_at) 
                IS NULL OR JULIANDAY(max(rental.due_at, rental.returned_at)) >= JULIANDAY(:PICKUP_DATE)) 
            OR (rental.status = 'reserved' 
                AND JULIANDAY(rental.due_at) > JULIANDAY(:PICKUP_DATE)))) 
            AND NOT EXISTS 
            (
                SELECT 1 
                FROM maintenance
                WHERE maintenance.vehicle_id = vehicle.vehicle_id AND
                (
                    maintenance.completed_at IS NULL OR
                    (
                        JULIANDAY(JULIANDAY(maintenance.started_at) < JULIANDAY(:DROPOFF_DATE))
                        AND JULIANDAY(JULIANDAY(maintenance.completed_at) > JULIANDAY(:PICKUP_DATE))
                    )
                )
            )
ORDER BY
    vehicle.make,
    vehicle.model,
    vehicle.model_year;


-- Maintenance records Query
SELECT
    maintenance.*,
    vehicle.*,
    CASE
        WHEN maintenance.completed_at IS NULL
            THEN 'unfinished'
        ELSE 'completed'
    END AS completion_state
FROM maintenance
JOIN vehicle
    ON vehicle.vehicle_id = maintenance.vehicle_id
ORDER BY
    maintenance.started_at,
    maintenance.maintenance_id;