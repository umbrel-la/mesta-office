INSERT INTO deskbook.floors (id, name) VALUES (1, 'Первый этаж'), (2, 'Второй этаж')
ON CONFLICT (id) DO NOTHING;

INSERT INTO deskbook.resources (id, floor_id, name, kind, zone, capacity, x, y, width, height) VALUES
    ('A-01', 1, 'Стол A-01', 'desk', 'Открытая зона', 1, 218, 107, 62, 36),
    ('A-02', 1, 'Стол A-02', 'desk', 'Открытая зона', 1, 309, 107, 62, 36),
    ('A-03', 1, 'Стол A-03', 'desk', 'Открытая зона', 1, 218, 168, 62, 36),
    ('A-04', 1, 'Стол A-04', 'desk', 'Открытая зона', 1, 309, 168, 62, 36),
    ('A-05', 1, 'Стол A-05', 'desk', 'Тихая зона', 1, 460, 107, 62, 36),
    ('A-06', 1, 'Стол A-06', 'desk', 'Тихая зона', 1, 551, 107, 62, 36),
    ('A-07', 1, 'Стол A-07', 'desk', 'Тихая зона', 1, 460, 168, 62, 36),
    ('A-08', 1, 'Стол A-08', 'desk', 'Тихая зона', 1, 551, 168, 62, 36),
    ('R-01', 1, 'Север', 'room', 'Западное крыло', 6, 51, 71, 120, 131),
    ('R-02', 1, 'Озеро', 'room', 'Южное крыло', 4, 51, 258, 169, 84),
    ('R-03', 1, 'Маяк', 'room', 'Южное крыло', 8, 236, 258, 169, 84),
    ('B-01', 2, 'Стол B-01', 'desk', 'Открытая зона', 1, 218, 107, 62, 36),
    ('B-02', 2, 'Стол B-02', 'desk', 'Открытая зона', 1, 309, 107, 62, 36),
    ('B-03', 2, 'Стол B-03', 'desk', 'Открытая зона', 1, 218, 168, 62, 36),
    ('B-04', 2, 'Стол B-04', 'desk', 'Открытая зона', 1, 309, 168, 62, 36),
    ('B-05', 2, 'Стол B-05', 'desk', 'Командная зона', 1, 460, 107, 62, 36),
    ('B-06', 2, 'Стол B-06', 'desk', 'Командная зона', 1, 551, 107, 62, 36),
    ('B-07', 2, 'Стол B-07', 'desk', 'Командная зона', 1, 460, 168, 62, 36),
    ('B-08', 2, 'Стол B-08', 'desk', 'Командная зона', 1, 551, 168, 62, 36),
    ('R-04', 2, 'Горизонт', 'room', 'Западное крыло', 8, 51, 71, 120, 131),
    ('R-05', 2, 'Сосны', 'room', 'Южное крыло', 4, 51, 258, 169, 84),
    ('R-06', 2, 'Облако', 'room', 'Южное крыло', 6, 236, 258, 169, 84)
ON CONFLICT (id) DO NOTHING;

WITH slots AS (
    SELECT (now() AT TIME ZONE 'Europe/Moscow')::date + offset_days AS day, sample.*
    FROM generate_series(0, 60) AS days(offset_days)
    CROSS JOIN (VALUES
        ('A-02', time '10:00', time '11:30'), ('A-07', time '09:30', time '11:00'),
        ('R-01', time '10:00', time '12:00'), ('R-03', time '14:00', time '15:00'),
        ('B-01', time '10:00', time '11:00'), ('B-08', time '09:00', time '12:00'),
        ('R-05', time '10:00', time '11:00'), ('R-06', time '14:00', time '15:00')
    ) AS sample(resource_id, start_time, end_time)
)
INSERT INTO deskbook.bookings (id, owner_id, confirmation_key, resource_id, starts_at, ends_at)
SELECT md5('mesta-demo:' || day || resource_id)::uuid,
    '00000000-0000-4000-8000-000000000001', md5('mesta-demo-key:' || day || resource_id)::uuid,
    resource_id, (day + start_time) AT TIME ZONE 'Europe/Moscow',
    (day + end_time) AT TIME ZONE 'Europe/Moscow'
FROM slots
ON CONFLICT DO NOTHING;
