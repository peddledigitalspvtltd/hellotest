export function ErrorHandlerFields() {
  return <p className="studio-caption">
    Connect the upstream node to this handler and set its error policy to “Route to error handler”.
    This branch passes the recorded failure to downstream steps. Permission failures always stop execution.
  </p>;
}
