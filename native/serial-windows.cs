using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Ports;
using System.Management;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

internal static class SerialConsoleHelper
{
    static volatile bool closing;
    static string Encode(string value)
    {
        return Convert.ToBase64String(Encoding.UTF8.GetBytes(value ?? ""));
    }

    static void List()
    {
        var metadata = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase);
        try
        {
            using (var search = new ManagementObjectSearcher(
                "SELECT Name,Manufacturer,PNPDeviceID FROM Win32_PnPEntity WHERE ClassGuid='{4d36e978-e325-11ce-bfc1-08002be10318}'"))
            using (var rows = search.Get())
            foreach (ManagementObject row in rows)
            using (row)
            {
                var name = Convert.ToString(row["Name"]);
                var match = Regex.Match(name, @"\((COM[0-9]+)\)$", RegexOptions.IgnoreCase);
                if (!match.Success) continue;
                var id = Convert.ToString(row["PNPDeviceID"]);
                var vid = Regex.Match(id, "VID_([0-9A-F]{4})", RegexOptions.IgnoreCase);
                var pid = Regex.Match(id, "PID_([0-9A-F]{4})", RegexOptions.IgnoreCase);
                metadata[match.Groups[1].Value] = new[] {
                    name, Convert.ToString(row["Manufacturer"]), vid.Groups[1].Value,
                    pid.Groups[1].Value, vid.Success && pid.Success ? id : ""
                };
            }
        }
        catch (ManagementException) { }
        catch (UnauthorizedAccessException) { }
        foreach (var port in SerialPort.GetPortNames())
        {
            if (!Regex.IsMatch(port, @"^COM[1-9][0-9]{0,4}$", RegexOptions.IgnoreCase)) continue;
            string[] row;
            if (!metadata.TryGetValue(port, out row)) row = new[] { port, "", "", "", "" };
            Console.Write(Encode(port));
            foreach (string value in row) Console.Write("\t" + Encode(value));
            Console.WriteLine();
        }
    }

    static void Receive(SerialPort port)
    {
        var buffer = new byte[4096];
        while (true)
        {
            try
            {
                int count = port.Read(buffer, 0, buffer.Length);
                if (count > 0) Console.WriteLine("D" + BitConverter.ToString(buffer, 0, count).Replace("-", ""));
            }
            catch (TimeoutException) { }
            catch (Exception error)
            {
                if (closing) return;
                if (error is IOException || error is InvalidOperationException || error is UnauthorizedAccessException)
                {
                    Console.WriteLine("E disconnected");
                    Environment.Exit(2);
                }
                throw;
            }
        }
    }

    static int Run(string[] args)
    {
        if (args.Length != 9 || args[0] != "open" ||
            !Regex.IsMatch(args[1], @"^COM[1-9][0-9]{0,4}$", RegexOptions.IgnoreCase))
            return 64;
        var stop = args[4] == "1.5" ? StopBits.OnePointFive : args[4] == "2" ? StopBits.Two : StopBits.One;
        var parity = (Parity)Enum.Parse(typeof(Parity), args[5], true);
        var flow = args[6] == "hardware" ? Handshake.RequestToSend :
                   args[6] == "software" ? Handshake.XOnXOff : Handshake.None;
        using (var port = new SerialPort(args[1], int.Parse(args[2]), parity, int.Parse(args[3]), stop))
        {
            port.ReadTimeout = 250;
            port.WriteTimeout = 4000;
            port.Handshake = flow;
            port.DtrEnable = args[7] == "on";
            if (flow != Handshake.RequestToSend) port.RtsEnable = args[8] == "on";
            port.Open();
            Console.WriteLine("R");
            new Thread(() => Receive(port)) { IsBackground = true }.Start();
            string request;
            try
            {
                while ((request = Console.ReadLine()) != null)
                {
                    if (request == "Q") break;
                    if (request == "B")
                    {
                        port.BreakState = true;
                        try { Thread.Sleep(250); }
                        finally { port.BreakState = false; }
                    }
                    else if (request.StartsWith("W") && request.Length <= 32769 && request.Length % 2 == 1)
                    {
                        var data = new byte[(request.Length - 1) / 2];
                        for (int i = 0; i < data.Length; i++)
                            data[i] = Convert.ToByte(request.Substring(1 + i * 2, 2), 16);
                        port.Write(data, 0, data.Length);
                    }
                    else return 64;
                    Console.WriteLine("A");
                }
            }
            finally { closing = true; }
        }
        return 0;
    }

    static int Main(string[] args)
    {
        try
        {
            if (args.Length == 1 && args[0] == "list") { List(); return 0; }
            return Run(args);
        }
        catch (UnauthorizedAccessException) { Console.WriteLine("E denied"); }
        catch (TimeoutException) { Console.WriteLine("E timeout"); }
        catch (IOException) { Console.WriteLine("E device"); }
        catch (ArgumentException) { Console.WriteLine("E settings"); }
        catch (InvalidOperationException) { Console.WriteLine("E device"); }
        return 2;
    }
}
