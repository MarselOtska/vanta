# Phone app

**Never run on a device or simulator.** It type-checks, bundles for both systems and generates its native projects. Its
inference, queue and marker code is tested on a computer. The camera, screens and timings are unproven.

## Build

You need Xcode, or Android Studio with a JDK. Expo Go does not work, because the app has native modules.

```sh
(cd packages/edge && npm ci)
cd apps/mobile
npm ci
npm run ios        # or: npm run android
```

## Connect a phone to your computer

The API listens on `127.0.0.1` by default, which a phone cannot reach. The command below opens it to your whole network, so
it also turns demo sign-in off and creates one administrator. Use a network you trust, and stop it afterwards.

```sh
cd services/inspection-api
ASPNETCORE_ENVIRONMENT=Development ASPNETCORE_URLS=http://0.0.0.0:5180 Demo__Enabled=false \
  Auth__SigningKey="$(openssl rand -hex 32)" Media__SigningKey="$(openssl rand -hex 32)" Workflow__Key="$(openssl rand -hex 32)" \
  Bootstrap__AdminEmail=admin@plant.example Bootstrap__AdminPassword="choose-a-long-one" \
  dotnet run --no-launch-profile
```

The keys are replaced because the development keys are public in this repository: with them, anyone on the network could sign
in as anyone. New keys on each start also sign everyone out.

The administrator is only created when no account with an email exists yet. Traffic is not encrypted this way; real use
needs HTTPS in front of the API. In the app, enter `http://<your computer>:5180`.

## Three modes

- **Server:** the photo goes to the server, which scores it.
- **Phone:** the phone scores it with the small model. The result is preliminary and the server still decides.
- **Replay:** uses an existing picture from the phone and labels it as recorded.

Markers are described in [markers](markers/README.md).
