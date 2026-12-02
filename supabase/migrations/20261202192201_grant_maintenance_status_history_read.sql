-- The history policy only permits reads for requests the caller can access.
-- Grant table access explicitly for databases without default read grants.
GRANT SELECT ON TABLE public."MaintenanceRequestStatusHistory" TO authenticated;
